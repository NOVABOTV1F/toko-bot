import { withTelegramFetchDiagnostics } from './fetch-diagnostics.js';

// Polling loop Telegram yang tahan gangguan jaringan (penyebab umum "fetch failed").
// Tidak ada token, URL penuh, atau isi jawaban API yang pernah ditulis ke log.

const clampInt = (value, min, max, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
};
const truthy = (value, fallback = true) => {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
};

const NETWORK_KINDS = {
  ENOTFOUND: 'dns', EAI_AGAIN: 'dns',
  ECONNREFUSED: 'connect', ECONNRESET: 'socket', ECONNABORTED: 'socket', EPIPE: 'socket',
  ETIMEDOUT: 'timeout', ESOCKETTIMEDOUT: 'timeout',
  ERR_SSL_CERTIFICATE_ERROR: 'tls', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'tls', DEPTH_ZERO_SELF_SIGNED_CERT: 'tls',
  ERR_HTTP_HEADERS_SENT: 'runtime',
  UND_ERR_SOCKET: 'socket',
  UND_ERR_CONNECT_TIMEOUT: 'connect',
  UND_ERR_HEADERS_TIMEOUT: 'timeout',
  UND_ERR_BODY_TIMEOUT: 'timeout',
  UND_ERR_ABORTED: 'abort',
  UND_ERR_INVALID_ARG: 'runtime',
  ERR_TLS_CERT_ALTNAME_INVALID: 'tls',
};

// Pesan error boleh ditampilkan hanya setelah token, URL, dan path dibersihkan.
export function safeErrorDetail(error, maxChars = 160) {
  const raw = [error?.telegramDescription, error?.message, error?.cause?.message]
    .filter(value => typeof value === 'string' && value.trim()).join(' ');
  return raw
    .replace(/https?:\/\/\S+/gi, '[tautan]')
    .replace(/\/bot[^/\s]+/gi, '/bot[token-disamarkan]')
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{20,}\b/g, '[token-disamarkan]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\/home\/\S+|\/app\/\S+|\/(?:tmp|var\/tmp)\/\S+/g, '[path]')
    .trim()
    .slice(0, Math.max(20, maxChars));
}

const safeCode = value => {
  const code = String(value || '').toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 48);
  return /^[A-Z][A-Z0-9_]{2,47}$/.test(code) ? code : '';
};

// Mengubah error fetch/undici menjadi kategori + kode yang aman untuk log.
export function describeTelegramError(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return { kind: 'abort', code: '' };
  const chain = [error, error?.cause, error?.cause?.cause];
  for (const item of chain) {
    if (!item) continue;
    const code = safeCode(item?.code);
    if (code && NETWORK_KINDS[code]) return { kind: NETWORK_KINDS[code], code };
  }
  const message = String(error?.message || '');
  if (/certificate|ssl|tls/i.test(message)) return { kind: 'tls', code: '' };
  if (/getaddrinfo|enotfound|eai_again/i.test(message)) return { kind: 'dns', code: '' };
  if (/socket hang up|econnreset|epipe/i.test(message)) return { kind: 'socket', code: '' };
  if (/timed out|timeout/i.test(message)) return { kind: 'timeout', code: '' };
  if (/proxy|env http_proxy/i.test(message)) return { kind: 'proxy', code: '' };
  return { kind: error?.name ? String(error.name).toLowerCase() : 'unknown', code: '' };
}

export function pollingSettings(env = process.env) {
  const timeoutSec = clampInt(env.TELEGRAM_POLL_TIMEOUT_SEC, 0, 55, 25);
  return {
    timeoutSec,
    fallbackTimeoutSec: clampInt(env.TELEGRAM_POLL_FALLBACK_TIMEOUT_SEC, 0, 5, 0),
    requestGraceMs: clampInt(env.TELEGRAM_POLL_GRACE_MS, 5_000, 120_000, 20_000),
    initialBackoffMs: clampInt(env.TELEGRAM_POLL_BACKOFF_MS, 200, 30_000, 1_000),
    maxBackoffMs: clampInt(env.TELEGRAM_POLL_MAX_BACKOFF_MS, 5_000, 600_000, 30_000),
    // Setelah kegagalan beruntun ini, poller turun ke short-poll (tanpa socket panjang).
    degradeAfterFailures: clampInt(env.TELEGRAM_POLL_DEGRADE_AFTER, 1, 20, 3),
    heartbeatMs: clampInt(env.TELEGRAM_POLL_HEARTBEAT_MS, 30_000, 3_600_000, 300_000),
    // Jeda saat token ditolak (401/404). Poller tetap hidup supaya proses lain tidak ikut mati.
    fatalRetryMs: clampInt(env.TELEGRAM_POLL_FATAL_RETRY_MS, 5_000, 900_000, 60_000),
    exitOnAuthFailure: truthy(env.TELEGRAM_POLL_EXIT_ON_AUTH_FAILURE, false),
    deleteWebhookOnStart: truthy(env.TELEGRAM_DELETE_WEBHOOK_ON_START, true),
    verifyTokenOnStart: truthy(env.TELEGRAM_VERIFY_TOKEN_ON_START, true),
  };
}

export function createTelegramPoller({
  name = 'telegram',
  token,
  env = process.env,
  fetchImpl = globalThis.fetch,
  onUpdates,
  logger = console,
  allowedUpdates = ['message'],
  timers = { setTimeout, clearTimeout },
  randomImpl = Math.random,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetchImpl harus berupa fungsi.');
  if (typeof onUpdates !== 'function') throw new Error('onUpdates harus berupa fungsi.');
  const settings = pollingSettings(env);
  const fetchApi = withTelegramFetchDiagnostics(fetchImpl, logger);
  const api = method => `https://api.telegram.org/bot${token}/${method}`;
  let offset = 0;
  let stopped = false;
  let insideLoop = false;
  let wake = null;
  let loopDone = null;
  let backoffMs = settings.initialBackoffMs;
  let shortPollMode = false;
  const stats = {
    name, startedAt: null, running: false, okPolls: 0, emptyPolls: 0, updateCount: 0,
    handlerErrors: 0, consecutiveFailures: 0, totalFailures: 0,
    lastErrorKind: '', lastErrorCode: '', lastHttpStatus: 0, lastTelegramErrorCode: 0,
    lastSuccessAt: null, shortPollMode: false, nextRetryInMs: 0, verifiedUsername: '', authRejects: 0,
  };
  const log = (level, line) => {
    const line80 = `telegram-${name}: ${line}`;
    if (typeof logger?.[level] === 'function') return logger[level](line80);
    if (typeof logger?.log === 'function') return logger.log(line80);
    return undefined;
  };
  const wait = ms => new Promise(resolve => {
    const id = timers.setTimeout(() => { wake = null; resolve(); }, ms);
    wake = () => { timers.clearTimeout(id); wake = null; resolve(); };
  });
  const jittered = ms => Math.round(ms * (0.75 + randomImpl() * 0.5));

  async function call(method, payload, timeoutMs) {
    const controller = new AbortController();
    const timer = timers.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchApi(api(method), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      return { response, data };
    } finally {
      timers.clearTimeout(timer);
    }
  }

  async function startupChecks() {
    if (settings.verifyTokenOnStart) {
      try {
        const { response, data } = await call('getMe', {}, 20_000);
        if (response.status === 401 || response.status === 404) {
          stats.lastHttpStatus = response.status;
          stats.authRejects += 1;
          log('error', `getMe ditolak Telegram (HTTP ${response.status}); periksa TELEGRAM_OWNER_BOT_TOKEN/TELEGRAM_STORE_BOT_TOKEN di linadigital.env tanpa menempelkannya ke chat.`);
          // Jangan keluar diam-diam: lanjut ke getUpdates agar penyebabnya tetap tercatat di log.
          if (settings.exitOnAuthFailure) return false;
          return true;
        }
        if (data?.ok) {
          stats.verifiedUsername = String(data.result?.username || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 64);
          log('info', `kredensial valid untuk @${stats.verifiedUsername || 'bot'}; jalur jaringan ke api.telegram.org hidup.`);
        } else {
          log('warn', 'getMe tidak mengembalikan hasil ok; polling tetap dicoba.');
        }
      } catch (error) {
        const info = describeTelegramError(error);
        stats.lastErrorKind = info.kind;
        stats.lastErrorCode = info.code;
        log('warn', `getMe awal gagal (${info.kind}${info.code ? ` ${info.code}` : ''}); lanjut mencoba getUpdates.`);
      }
    }
    if (settings.deleteWebhookOnStart) {
      try {
        const { response, data } = await call('deleteWebhook', { drop_pending_updates: false }, 20_000);
        if (data?.ok) log('info', 'webhook lama dilepas agar getUpdates tidak bentrok (409).');
        else log('warn', `deleteWebhook tidak sukses (HTTP ${response.status}); jika muncul 409, matikan TELEGRAM_DELETE_WEBHOOK_ON_START dan hapus webhook dari sisi server webhook.`);
      } catch (error) {
        const info = describeTelegramError(error);
        log('warn', `deleteWebhook awal gagal (${info.kind}${info.code ? ` ${info.code}` : ''}); lanjut.`);
      }
    }
    return true;
  }

  async function runLoop() {
    insideLoop = true;
    if (!(await startupChecks())) {
      insideLoop = false;
      stats.running = false;
      return;
    }
    stats.startedAt = new Date().toISOString();
    let lastHeartbeat = Date.now();
    while (!stopped) {
      const timeoutSec = shortPollMode ? settings.fallbackTimeoutSec : settings.timeoutSec;
      stats.shortPollMode = shortPollMode;
      try {
        const { response, data } = await call('getUpdates', {
          offset,
          timeout: timeoutSec,
          allowed_updates: allowedUpdates,
        }, (timeoutSec * 1000) + settings.requestGraceMs);

        if (response.status === 409) {
          stats.consecutiveFailures += 1;
          stats.totalFailures += 1;
          stats.lastHttpStatus = 409;
          log('error', 'getUpdates ditolak 409 Conflict: ada poller/webhook lain yang memakai token ini. Hentikan duplikasi proses (panel restart penuh) atau set TELEGRAM_MODE=webhook.');
          stats.nextRetryInMs = jittered(backoffMs);
          await wait(stats.nextRetryInMs);
          backoffMs = Math.min(settings.maxBackoffMs, backoffMs * 2);
          continue;
        }
        if (response.status === 401 || response.status === 404) {
          stats.lastHttpStatus = response.status;
          stats.authRejects += 1;
          if (settings.exitOnAuthFailure) {
            log('error', `token ditolak Telegram (HTTP ${response.status}); TELEGRAM_POLL_EXIT_ON_AUTH_FAILURE aktif sehingga polling dihentikan.`);
            break;
          }
          stats.nextRetryInMs = settings.fatalRetryMs;
          if (stats.authRejects === 1 || stats.authRejects % 10 === 0) {
            log('error', `token ditolak Telegram (HTTP ${response.status}); nama bot/username tidak diterima. Periksa TELEGRAM_OWNER_BOT_TOKEN atau TELEGRAM_STORE_BOT_TOKEN di linadigital.env (jangan tempel ke chat). Coba ulang tiap ${Math.round(settings.fatalRetryMs / 1000)}s, percobaan ke-${stats.authRejects}.`);
          }
          await wait(settings.fatalRetryMs);
          continue;
        }
        if (data?.ok === false) {
          stats.lastTelegramErrorCode = Number(data.error_code || 0);
          if (stats.lastTelegramErrorCode === 429) {
            const retryAfter = clampInt(data.parameters?.retry_after ?? data.retry_after, 1, 600, 5);
            stats.nextRetryInMs = retryAfter * 1000;
            log('warn', `rate limit Telegram 429; jeda nyata ${retryAfter}s.`);
            await wait(stats.nextRetryInMs);
            continue;
          }
          throw Object.assign(new Error(`Telegram API error ${stats.lastTelegramErrorCode}`), { telegramDescription: String(data.description || '').slice(0, 200) });
        }
        if (!response.ok || !Array.isArray(data?.result)) {
          stats.lastHttpStatus = response.status;
          throw Object.assign(new Error(`getUpdates HTTP ${response.status}`), { httpStatus: response.status });
        }

        stats.okPolls += 1;
        stats.consecutiveFailures = 0;
        stats.lastErrorKind = '';
        stats.lastErrorCode = '';
        stats.lastHttpStatus = 0;
        stats.lastSuccessAt = new Date().toISOString();
        if (shortPollMode && !stopped) {
          shortPollMode = false;
          log('info', 'koneksi stabil; kembali ke long-poll.');
        }
        backoffMs = settings.initialBackoffMs;
        const updates = data.result;
        if (!updates.length) stats.emptyPolls += 1;
        for (const update of updates) {
          stats.updateCount += 1;
          try {
            await onUpdates(update);
          } catch (error) {
            stats.handlerErrors += 1;
            log('error', `update ${update?.update_id ?? '?'} gagal diproses: ${String(error?.message || error).replace(/https?:\/\/\S+/gi, '[tautan] ').slice(0, 200)}`);
          }
          if (typeof update?.update_id === 'number') offset = Math.max(offset, update.update_id + 1);
        }
        if (shortPollMode) await wait(clampInt(env.TELEGRAM_POLL_FALLBACK_INTERVAL_MS, 250, 5_000, 1_200));
      } catch (error) {
        const info = describeTelegramError(error);
        stats.consecutiveFailures += 1;
        stats.totalFailures += 1;
        stats.lastErrorKind = info.kind;
        stats.lastErrorCode = info.code;
        shortPollMode = stats.consecutiveFailures >= settings.degradeAfterFailures
          ? true
          : shortPollMode;
        const waitMs = jittered(Math.min(settings.maxBackoffMs, backoffMs * (2 ** Math.min(4, stats.consecutiveFailures - 1))));
        backoffMs = Math.min(settings.maxBackoffMs, backoffMs * 2);
        stats.nextRetryInMs = waitMs;
        const detail = error?.httpStatus ? `HTTP ${error.httpStatus}` : safeErrorDetail(error);
        log(stats.consecutiveFailures === 1 ? 'error' : 'warn', `polling gagal (${info.kind}${info.code ? ` ${info.code}` : ''}${detail ? `; ${detail}` : ''}); percobaan ulang ke-${stats.consecutiveFailures} dalam ${Math.round(waitMs / 100) / 10}s${shortPollMode ? ' [mode short-poll: koneksi singkat, hindari socket idle panjang]' : ''}.`);
        await wait(waitMs);
      }
      const now = Date.now();
      if (now - lastHeartbeat >= settings.heartbeatMs) {
        lastHeartbeat = now;
        log('info', `status: ${stats.okPolls} poll sukses, ${stats.updateCount} update, ${stats.handlerErrors} error handler, ${stats.totalFailures} error jaringan${stats.lastErrorKind ? ` (terakhir ${stats.lastErrorKind}${stats.lastErrorCode ? ` ${stats.lastErrorCode}` : ''})` : ''}.`);
      }
    }
    insideLoop = false;
    stats.running = false;
  }

  return {
    name,
    settings,
    getStats: () => ({ ...stats, offset, running: stats.running }),
    start() {
      if (loopDone) return loopDone;
      stats.running = true;
      log('info', `mulai polling long-poll timeout ${settings.timeoutSec}s, deleteWebhook ${settings.deleteWebhookOnStart ? 'on' : 'off'}.`);
      loopDone = runLoop().finally(() => {
        stats.running = false;
      });
      return loopDone;
    },
    async stop() {
      stopped = true;
      stats.running = false;
      wake?.();
      // Jangan menunggu loop dari dalam loop sendiri (deadlock saat handler memanggil stop).
      if (!insideLoop) await loopDone?.catch(() => {});
    },
  };
}
