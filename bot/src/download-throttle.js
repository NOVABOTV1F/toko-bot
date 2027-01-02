// Throttle jujur per-host untuk downloader: cooldown setelah kegagalan 403/rate-limit,
// kebijakan retry + backoff, dan format ETA yang boleh ditampilkan ke user.
//
// Alasan ada: di IP datacenter, YouTube/TikTok biasanya memblokir request KE-2 dst dalam
// waktu singkat ("cuma bisa 1, sisanya error"). Menembak ulang secepat mungkin justru
// memperpanjang blokir. Jadi bot menunggu sebentar, bilang ke user berapa lama, dan hanya
// retry untuk sebab yang memang ada gunanya diulang (jaringan / rate limit).
//
// State hanya di memori (map kecil, maksimal beberapa ratus host): restart server = reset,
// itu memang diinginkan supaya cooldown tidak menahan permintaan pertama setelah maintenance.

const MAX_TRACKED_HOSTS = 200;
const DEFAULT_COOLDOWN_MS = {
  BLOCKED_403: 60_000,
  IMPERSONATION: 45_000,
  RATE_LIMIT: 180_000,
  SOURCE_UNAVAILABLE: 20_000,
  NETWORK: 15_000,
  SIZE_LIMIT: 0,
  UNKNOWN: 15_000,
};

const num = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : fallback;
};

export function hostOf(url) {
  try { return new URL(String(url)).hostname.toLowerCase(); } catch { return ''; }
}

/**
 * Kunci cooldown: subdomain/short-link dari situs yang sama harus dihitung satu keluarga,
 * kalau tidak, blokir youtube.com bisa dilewati pakai youtu.be dan bot terus-terusan nyungsep.
 */
const HOST_FAMILIES = {
  'youtu.be': 'youtube.com',
  'music.youtube.com': 'youtube.com',
  'm.youtube.com': 'youtube.com',
  'www.youtube-nocookie.com': 'youtube.com',
  'vm.tiktok.com': 'tiktok.com',
  'vt.tiktok.com': 'tiktok.com',
  'm.tiktok.com': 'tiktok.com',
  'www.tiktok.com': 'tiktok.com',
  'mobile.twitter.com': 'twitter.com',
  'x.com': 'twitter.com',
  'www.x.com': 'twitter.com',
};
export function throttleKey(url) {
  const host = hostOf(url);
  if (!host) return '';
  if (HOST_FAMILIES[host]) return HOST_FAMILIES[host];
  return host.startsWith('www.') ? host.slice(4) : host;
}

/** "135000" -> "2 menit 15 detik" (untuk pesan yang bisa dipahami user). */
export function formatWait(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  if (total < 1000) return 'beberapa saat';
  const minutes = Math.floor(total / 60_000), seconds = Math.round((total % 60_000) / 1000);
  if (!minutes) return `${seconds} detik`;
  return seconds ? `${minutes} menit ${seconds} detik` : `${minutes} menit`;
}

/**
 * @param {{ env?: object, now?: () => number, logger?: (...args:any[]) => void }} options
 */
export function createHostThrottle({ env = process.env, now = () => Date.now(), logger = null } = {}) {
  const state = new Map();
  const scale = env.DOWNLOAD_COOLDOWN_MS === undefined ? 1 : (num(env.DOWNLOAD_COOLDOWN_MS, 60_000) === 0 ? 0 : 1);
  const cooldownFor = kind => {
    if (!scale) return 0;
    if (env.DOWNLOAD_COOLDOWN_MS !== undefined) return num(env.DOWNLOAD_COOLDOWN_MS, 0);
    return num(env[`DOWNLOAD_COOLDOWN_${String(kind || 'UNKNOWN').toUpperCase().replace(/[^A-Z0-9]/g, '_')}_MS`], DEFAULT_COOLDOWN_MS[kind] ?? DEFAULT_COOLDOWN_MS.UNKNOWN);
  };

  const touch = host => {
    // Batasi ukuran map supaya RAM 1 GB aman.
    if (state.size >= MAX_TRACKED_HOSTS && !state.has(host)) {
      const oldest = state.keys().next().value;
      if (oldest) state.delete(oldest);
    }
  };

  return {
    /** Catat kegagalan `kind` untuk host asal URL; kind yang tidak diblokir = cooldown singkat. */
    recordFailure(url, kind = 'UNKNOWN') {
      const host = throttleKey(url);
      const wait = cooldownFor(kind);
      if (!host || wait <= 0) return 0;
      touch(host);
      state.set(host, { until: now() + wait, kind, hits: (state.get(host)?.hits || 0) + 1 });
      logger?.('downloader cooldown dipasang', host, kind, formatWait(wait));
      return wait;
    },
    /** Sukses = host boleh dipakai lagi langsung. */
    recordSuccess(url) {
      const host = throttleKey(url);
      if (host) state.delete(host);
    },
    /** Sisa cooldown (ms) untuk URL/host; 0 bila bebas. */
    remainingMs(url, at = now()) {
      const host = throttleKey(url);
      const row = host ? state.get(host) : null;
      if (!row) return 0;
      const left = row.until - at;
      if (left <= 0) { state.delete(host); return 0; }
      return left;
    },
    /** Info host mana saja yang sedang cooldown (untuk /cekdownloader). */
    active(nowMs = now()) {
      const rows = [];
      for (const [host, row] of state) {
        const left = row.until - nowMs;
        if (left > 0) rows.push({ host, kind: row.kind, remainingMs: left, hits: row.hits });
        else state.delete(host);
      }
      return rows.sort((a, b) => b.remainingMs - a.remainingMs);
    },
    reset() { state.clear(); },
  };
}

/**
 * Kebijakan retry: hanya sebab yang memang ada peluangnya kalau diulang.
 * 403/impersonation tidak di-retry langsung (butuh cookies/curl_cffi, bukan repeat).
 * @returns {{ attempts: number, delayMs: number, kinds: string[] }}
 */
export function retryPolicy(env = process.env) {
  const kinds = String(env.DOWNLOAD_RETRY_KINDS || 'RATE_LIMIT,NETWORK').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);
  return {
    attempts: Math.max(0, Math.min(3, num(env.DOWNLOAD_RETRY_ATTEMPTS, 1))),
    delayMs: Math.max(0, Math.min(60_000, num(env.DOWNLOAD_RETRY_DELAY_MS, 4_000))),
    kinds: kinds.length ? kinds : ['RATE_LIMIT', 'NETWORK'],
  };
}

/** Backoff eksponensial sederhana + batas atas (percobaan ke-n, n mulai 1). */
export function backoffDelayMs(attempt = 1, baseMs = 4_000, capMs = 30_000) {
  const index = Math.max(1, Math.round(Number(attempt) || 1));
  return Math.min(capMs, baseMs * 2 ** (index - 1));
}

/** Perkiraan waktu selesai antrean (detik) supaya pesan "tunggu" tidak kosong. */
export function estimateQueueWaitMs({ position = 0, avgJobMs = 25_000 } = {}) {
  const pos = Math.max(0, Math.round(Number(position) || 0));
  if (!pos) return 0;
  return pos * Math.max(1000, Math.round(Number(avgJobMs) || 25_000));
}

let shared = null;
/** Instance bersama untuk proses bot (Telegram + WhatsApp berbagi cooldown yang sama). */
export function hostThrottle(options = {}) {
  if (!shared) shared = createHostThrottle(options);
  return shared;
}
export function resetHostThrottle() { shared = null; }

export default { createHostThrottle, hostThrottle, retryPolicy, backoffDelayMs, formatWait, hostOf, throttleKey, estimateQueueWaitMs };
