/**
 * Diagnosa "bot diem total" untuk toko-bot — hanya membaca, tidak mengubah apa pun.
 *
 * Aturan aman: token, API key, isi linadigital.env, webhook URL, dan isi pesan
 * TIDAK PERNAH ditampilkan. Yang muncul hanya status (terisi/kosong), format valid,
 * @username bot (identitas publik), kategori error, dan nomor update.
 *
 * Pakai di server:
 *   cd ~/toko-bot && node scripts/diagnose-toko.js --online
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { enabledServices, telegramStartupDiagnostics } from './service-config.js';
import { readPollerStatus, pollerStatusDir } from '../telegram/poller-registry.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN_SHAPE = /^\d+:[A-Za-z0-9_-]{30,}$/;
const FLAG_ON = value => /^(1|true|yes|on)$/i.test(String(value ?? '').trim());

/** Tidak pernah mengembalikan token; hanya keterangan aman. */
export function describeSecret(value) {
  const text = String(value ?? '').trim();
  if (!text) return 'KOSONG';
  if (TOKEN_SHAPE.test(text)) return `terisi (format token bot valid, panjang ${text.length})`;
  if (/^[A-Za-z0-9_-]{10,}$/.test(text)) return `terisi (bukan format "angka:token" bot Telegram, panjang ${text.length})`;
  return `terisi tapi format tidak dikenal (panjang ${text.length}) — cek spasi/tanda kutip di linadigital.env`;
}

export function buildConfigLines(env = process.env) {
  const storeToken = String(env.TELEGRAM_STORE_BOT_TOKEN || '').trim();
  const ownerToken = String(env.TELEGRAM_OWNER_BOT_TOKEN || '').trim();
  const ownerChat = String(env.OWNER_CHAT_ID || '').trim();
  const lines = ['KONFIGURASI (nilai rahasia tidak ditampilkan)'];
  lines.push(`- TELEGRAM_STORE_BOT_TOKEN: ${describeSecret(storeToken)}`);
  lines.push(`- TELEGRAM_OWNER_BOT_TOKEN: ${describeSecret(ownerToken)}`);
  lines.push(`- OWNER_CHAT_ID: ${ownerChat ? (/^\d{1,20}$/.test(ownerChat) ? 'terisi (format ID numerik)' : 'terisi tapi bukan angka → bot owner akan menolak semua chat') : 'KOSONG → bot owner menolak semua chat'}`);
  lines.push(`- TELEGRAM_STORE_MODE: ${env.TELEGRAM_STORE_MODE || 'polling'} · TELEGRAM_MODE: ${env.TELEGRAM_MODE || 'polling'}`);
  lines.push(`- WHATSAPP_ENABLED: ${env.WHATSAPP_ENABLED || '(kosong)'} → bot WA ${FLAG_ON(env.WHATSAPP_ENABLED) ? 'ikut start-all' : 'TIDAK dijalankan'}`);
  lines.push(`- PORT: ${env.PORT || '(kosong, default 3000)'} · NODE_ENV: ${env.NODE_ENV || '(kosong)'}`);
  lines.push(`- service yang akan dijalankan npm start: ${enabledServices(env).map(([label]) => label).join(', ') || '(tidak ada!)'}`);
  for (const warning of telegramStartupDiagnostics(env)) lines.push(`- catatan: ${warning}`);
  return lines;
}

/** Probe perintah lokal: hanya baris pertama output, tanpa isi environment. */
export function runToolProbe(command, args = [], { timeoutMs = 15000 } = {}) {
  try {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
    if (result.error) return { ok: false, code: result.error.code || 'spawn-gagal', out: '', err: String(result.error.message || '').slice(0, 160) };
    const out = String(result.stdout || '');
    const err = String(result.stderr || '');
    if (result.status !== 0) return { ok: false, code: `keluar-${result.status}`, out, err: err.replace(/[\r\n]+/g, ' ').trim().slice(0, 160) };
    return { ok: true, code: 'ok', out, err: '' };
  } catch (error) {
    return { ok: false, code: 'gagal', out: '', err: String(error?.message || error).slice(0, 160) };
  }
}

/**
 * Kesiapan yt-dlp: versi, ffmpeg, dan kemampuan browser impersonation (curl_cffi).
 * Tanpa kemampuan ini TikTok/Shorts akan balas HTTP 403, jadi wajib dilaporkan.
 * Nilai rahasia tidak pernah ikut tercetak.
 */
export function buildToolingLines({ env = process.env, probeImpl = runToolProbe } = {}) {
  const ytDlp = String(env.YT_DLP_PATH || 'yt-dlp').trim() || 'yt-dlp';
  const lines = ['KOMPONEN UNDUHAN (yt-dlp / ffmpeg / impersonation)'];
  const version = probeImpl(ytDlp, ['--version']);
  if (!version.ok) {
    lines.push(`- yt-dlp: TIDAK JALAN (${version.code}${version.err ? ` · ${version.err.slice(0, 80)}` : ''}) → unduhan lokal mustahil; pasang lewat "bash install-tools.sh --install"`);
  } else {
    lines.push(`- yt-dlp: ${(String(version.out).trim().split(/\r?\n/)[0] || '?').slice(0, 40)}`);
  }
  for (const [name, bin] of [['ffmpeg', env.FFMPEG_PATH || 'ffmpeg'], ['ffprobe', env.FFPROBE_PATH || 'ffprobe']]) {
    const probe = probeImpl(String(bin).trim() || name, ['-version']);
    lines.push(`- ${name}: ${probe.ok ? 'ada' : `TIDAK JALAN (${probe.code}) → konversi MP3/MP4 gagal`}`);
  }

  const impersonate = probeImpl(ytDlp, ['--impersonate', 'list']);
  const targets = impersonate.ok
    ? String(impersonate.out).split(/\r?\n/).map(line => line.trim().split(/\s+/)[0]).filter(token => /^(chrome|safari|edge|firefox|opera|brave|vivaldi|tick|tor|i)[-_]/i.test(token))
    : [];
  if (!version.ok) {
    lines.push('- impersonation: tidak bisa dicek (yt-dlp tidak jalan)');
  } else if (targets.length) {
    lines.push(`- impersonation: ADA (${targets.length} target, contoh ${targets.slice(0, 3).join(', ')}) → TikTok/Shorts punya peluang lolos 403`);
    const active = String(env.YT_DLP_IMPERSONATE || '').trim();
    lines.push(active && !/^(0|false|off|none)$/i.test(active)
      ? `- YT_DLP_IMPERSONATE: terisi (bot mengirim --impersonate ${active.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40)})`
      : '- YT_DLP_IMPERSONATE: KOSONG → isi `chrome-131` (atau target dari daftar di atas) lalu restart bot supaya TikTok ikut dipakai');
  } else {
    const hint = /invalid choice|unrecognized|no such option|not a valid/i.test(`${impersonate.err} ${impersonate.out}`)
      ? 'yt-dlp terlalu lama untuk mendukung --impersonate'
      : 'curl_cffi belum terpasang di environment yt-dlp';
    lines.push(`- impersonation: TIDAK ADA (${hint}) → TikTok/Shorts akan HTTP 403. Solusi gratis: pipx inject yt-dlp curl_cffi (pipx) atau python3 -m pip install -U "yt-dlp[default]" curl_cffi (pip), lalu cek "yt-dlp --impersonate list" dan set YT_DLP_IMPERSONATE`);
  }
  for (const [name, value] of [['YT_DLP_PATH', env.YT_DLP_PATH], ['NAZE_API_KEY', env.NAZE_API_KEY], ['DKEY_API_KEY', env.DKEY_API_KEY]]) {
    lines.push(`- ${name}: ${describeSecret(value)}`);
  }
  lines.push('- catatan: nama variabel saja yang ditampilkan, isinya tidak pernah. Lengkapi lewat linadigital.env lalu restart penuh.');
  return lines;
}

export function formatPollerRows(rows = []) {
  if (!rows.length) return ['- belum ada file status poller (proses poller belum pernah start atau POLLER_STATUS_DIR salah)'];
  return rows.map(row => {
    const bits = [
      `nama ${row.name || '?'}`,
      `running ${row.running ? 'ya' : 'TIDAK'}`,
      `poll sukses ${row.okPolls ?? 0}`,
      `update ${row.updateCount ?? 0}`,
      `error handler ${row.handlerErrors ?? 0}`,
      `gagal beruntun ${row.consecutiveFailures ?? 0}`,
    ];
    if (row.lastErrorKind) bits.push(`error terakhir ${row.lastErrorKind}${row.lastErrorCode ? `/${row.lastErrorCode}` : ''}`);
    if (row.lastHttpStatus) bits.push(`HTTP ${row.lastHttpStatus}`);
    if (row.authRejects) bits.push(`token ditolak ${row.authRejects}x`);
    bits.push(`sukses terakhir ${row.lastSuccessAt || 'belum ada'}`);
    if (row.nextRetryInMs) bits.push(`coba lagi ${Math.round(row.nextRetryInMs / 1000)}s`);
    return `- ${bits.join(' · ')}`;
  });
}

export function formatOnlineRow(name, result) {
  if (result?.ok) {
    const username = String(result.username || '?').replace(/[^A-Za-z0-9_]/g, '');
    const webhook = result.webhookSet
      ? `WEBHOOK AKTIF (url disamarkan, pending ${result.pendingUpdateCount ?? '?'}) → getUpdates tidak akan menerima pesan`
      : 'webhook tidak aktif (baik untuk polling)';
    return `- ${name}: token diterima, bot @${username} · ${webhook}`;
  }
  const kind = String(result?.kind || 'unknown').replace(/[^a-z0-9_]/g, '').slice(0, 24);
  const http = result?.httpStatus ? ` HTTP ${result.httpStatus}` : '';
  return `- ${name}: TIDAK BISA DIJANGKAU (${kind}${http}) ${result?.detail || ''}`.trim();
}

/** Cek jaringan ke Telegram: hanya getMe/getWebhookInfo/getUpdates, tanpa membaca isi pesan. */
export async function probeTelegram({ token, fetchImpl = fetch, label = 'bot' }) {
  const value = String(token || '').trim();
  if (!value) return { ok: false, kind: 'token-kosong' };
  if (!TOKEN_SHAPE.test(value)) return { ok: false, kind: 'token-format-salah' };
  const call = async method => {
    const response = await fetchImpl(`https://api.telegram.org/bot${value}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(20_000),
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  };
  try {
    const me = await call('getMe');
    if (!me.data?.ok) {
      return { ok: false, kind: me.response.status === 401 || me.response.status === 404 ? 'token-ditolak' : 'getMe-gagal', httpStatus: me.response.status };
    }
    let webhook = {};
    try {
      const info = await call('getWebhookInfo');
      webhook = {
        webhookSet: Boolean(info.data?.result?.url),
        pendingUpdateCount: Number(info.data?.result?.pending_update_count || 0) || 0,
        webhookLastError: String(info.data?.result?.last_error_message || '').slice(0, 120).replace(/https?:\/\/\S+/gi, '[tautan]'),
      };
    } catch { /* webhook info bukan blocker */ }
    let queued = null;
    try {
      const pending = await call('getUpdates');
      queued = Array.isArray(pending.data?.result) ? pending.data.result.length : null;
    } catch { /* offset tidak digeser, update tetap aman */ }
    return {
      ok: true,
      username: String(me.data.result?.username || ''),
      ...webhook,
      queuedSample: queued,
      label,
    };
  } catch (error) {
    const message = String(error?.message || error).replace(/https?:\/\/\S+/gi, '[tautan]').replace(/\b\d{8,10}:[A-Za-z0-9_-]{20,}\b/g, '[token]').slice(0, 120);
    const code = String(error?.cause?.code || error?.code || '').toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 24);
    return { ok: false, kind: code || (error?.name === 'TimeoutError' ? 'timeout' : 'network'), detail: message };
  }
}

export function formatDiskLines({ freeBytes, envFile, statusDir, dataDir }) {
  const gib = value => `${(Number(value) / 1024 ** 3).toFixed(2)} GB`;
  const modeText = mode => (mode & 0o777).toString(8);
  const lines = ['DISK & BERKAS'];
  lines.push(`- disk bebas folder proyek: ${freeBytes === null ? 'tidak terbaca' : gib(freeBytes)} (butuh ≥180 MB agar antrean download mau jalan)`);
  lines.push(`- linadigital.env: ${envFile.exists ? `ada, permission ${modeText(envFile.mode)}${(envFile.mode & 0o077) ? ' → terlalu longgar, chmod 600' : ''}` : 'TIDAK ADA di folder proyek (isi env panel mungkin dipakai, cek variabel process)'}`);
  lines.push(`- folder data: ${dataDir.exists ? `ada (${dataDir.entries} entri)` : 'belum ada (akan dibuat saat order pertama)'}`);
  lines.push(`- folder status poller: ${statusDir.exists ? `ada (${pollerStatusDir(process.env)})` : `belum ada (${pollerStatusDir(process.env)}) → poller belum pernah jalan`}`);
  return lines;
}

export async function buildDiagnoseReport({
  env = process.env,
  online = false,
  fetchImpl = fetch,
  fsImpl = fs,
  root = ROOT,
} = {}) {
  const lines = [
    'DIAGNOSA TOKO-BOT (read-only, tanpa menampilkan rahasia)',
    `waktu: ${new Date().toISOString()} · node ${process.version} · ${os.type()} ${os.release()}`,
    `RAM bebas sistem: ${(os.freemem() / 1024 ** 3).toFixed(2)} GB · beban: ${os.loadavg().map(value => value.toFixed(2)).join(' ')} · cwd: ${process.cwd()}`,
  ];

  lines.push('', ...buildConfigLines(env));

  lines.push('', ...buildToolingLines({ env }));

  let rows = [];
  try { rows = await readPollerStatus({ env, fsImpl }); } catch { rows = []; }
  lines.push('', 'STATUS POLLER (dari file heartbeat)', ...formatPollerRows(rows));

  let freeBytes = null;
  try {
    const stats = await fsImpl.statfs(root);
    freeBytes = Number(stats.bsize) * Number(stats.bavail);
  } catch { freeBytes = null; }

  const statPath = async target => {
    try { const stats = await fsImpl.stat(target); return { exists: true, mode: stats.mode, entries: stats.isDirectory() ? (await fsImpl.readdir(target)).length : 0 }; } catch { return { exists: false, mode: 0, entries: 0 }; }
  };
  const envFile = await statPath(path.join(root, 'linadigital.env'));
  const dataDir = await statPath(path.join(root, 'data'));
  const statusDir = await statPath(pollerStatusDir(env));
  lines.push('', ...formatDiskLines({ freeBytes, envFile, statusDir, dataDir }));

  if (online) {
    lines.push('', 'CEK KE TELEGRAM (identitas publik saja)');
    const store = await probeTelegram({ token: env.TELEGRAM_STORE_BOT_TOKEN, fetchImpl, label: 'bot toko' });
    const owner = await probeTelegram({ token: env.TELEGRAM_OWNER_BOT_TOKEN, fetchImpl, label: 'bot owner' });
    lines.push(formatOnlineRow('bot toko', store), formatOnlineRow('bot owner', owner));
    if (store.webhookSet || owner.webhookSet) {
      lines.push('- catatan: ada webhook aktif. Untuk polling, jalankan deleteWebhook dari panel/Telegram atau set TELEGRAM_DELETE_WEBHOOK_ON_START=1 lalu restart penuh.');
    }
    if (store.ok && owner.ok && store.username && store.username === owner.username) {
      lines.push('- bahaya: token bot toko dan bot owner menunjuk ke bot yang sama → satu poller akan mematikan yang lain (409).');
    }
  } else {
    lines.push('', '(cek jaringan dilewati; pakai --online untuk getMe/getWebhookInfo)');
  }

  lines.push('', 'LANGKAH BERIKUTNYA',
    '- Pastikan service benar-benar hidup: lihat log start-all, cari baris "[telegram-customer-store] process mulai" dan "mulai polling".',
    '- Kalau ada "token ditolak Telegram (HTTP 401/404)": token di linadigital.env salah/kedaluwarsa, perbaiki lewat panel lalu restart penuh.',
    '- Kalau ada "getUpdates ditolak 409 Conflict": masih ada webhook atau poller ganda yang memakai token yang sama.',
    '- Kalau ada "DNS/connect/socket": server sedang tidak bisa keluar ke api.telegram.org ( cek `node scripts/diagnose-toko.js --online`).',
    '- Kalau "impersonation: TIDAK ADA" dan sumbernya TikTok/Shorts: pasang curl_cffi di environment yt-dlp yang sama (pipx inject yt-dlp curl_cffi), cek `yt-dlp --impersonate list`, lalu isi YT_DLP_IMPERSONATE=chrome-131 dan restart.',
    '- Kalau muncul "Layanan media online (NaZe) belum dikonfigurasi oleh owner": NAZE_API_KEY kosong, jadi jalur cadangan mati dan bot hanya andalkan yt-dlp lokal. Isi di linadigital.env lalu restart.',
    '- Kirim /menu, !menu, atau .menu ke bot toko lewat chat privat (bukan grup).');
  return lines.join('\n');
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const online = process.argv.includes('--online');
  const report = await buildDiagnoseReport({ online });
  console.log(report);
}
