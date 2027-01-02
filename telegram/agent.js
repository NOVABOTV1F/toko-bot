import { isIP } from 'node:net';
import path from 'node:path';
import { askAI, selectedAIProvider } from '../bot/src/ai.js';
import { clearTelegramMemory, getTelegramGroup, getTelegramMemory, getTelegramResearch, saveTelegramResearch, setTelegramGroup, setTelegramMemory } from './state.js';
import { channelLimits, getResourceLimits, withResourceJob } from '../bot/src/resource-queue.js';
import { validSource } from '../bot/src/naze-api.js';
import { downloadQueueOptions, runDownloadFlow } from '../bot/src/download-flow.js';
import {
  addRedeemCode, addStoreBalance, deleteRedeemCode, describeMembership, effectiveDiscountPercent,
  getAnimeAccess, getMembership, getStoreBalance, getStoreUser, grantMembership, listRedeemCodes, MEMBERSHIP_TIERS, parsePlainAmount,
  deleteDownloadHistory, listDownloadHistory, recordDownloadHistory, setAnimeAccess,
} from './store-state.js';
import { checkAnimeCooldown, fetchAnimeByName, fetchCategoryAnime, listAnimeCategories, markAnimeCooldown } from './anime-owner.js';
import { deleteDownloadedFile } from '../bot/src/local-downloader.js';
import { parseQualityHint, formatDuration } from '../bot/src/download-quality.js';
import { lrcFilename, resolveLyrics, splitTitleArtist, parseManualLyrics, hasTimestamps } from '../bot/src/lyrics.js';
import { mediaReadiness, formatMediaReadiness } from '../bot/src/media-readiness.js';
import { queueStatusReport } from '../bot/src/queue-report.js';
import { hostThrottle } from '../bot/src/download-throttle.js';
import {
  cleanupPolicy, deleteAfterSend, diskSnapshot, formatCleanupPlan, formatDiskReport, formatDiskSnapshot, planDownloadCleanup, sweepAfterJob,
} from '../bot/src/download-cleanup.js';
import { parseCommand } from './command-text.js';

const MAX_REPLY = 4000;
const MAX_PAGE = 1_000_000;
const MAX_TELEGRAM_FILE = 20 * 1024 * 1024;
const SYSTEM_PROMPT = 'Kamu agen AI pribadi Telegram untuk owner. Jawab bahasa Indonesia santai, jelas, dan jujur. Perintah nyata hanya yang tercantum pada /menu dan dikerjakan oleh kode aplikasi; jangan mengklaim bisa membaca project/server lokal, mengubah stok, memantau proses WhatsApp, menghasilkan kode pairing, mengirim file/pesan, atau melakukan aksi apa pun kecuali hasil tool/perintah yang memang membuktikannya. WhatsApp pairing harus dikonfigurasi owner di server dan kode hanya dilihat sendiri melalui panel HTTPS owner, bukan diminta/dikirim di chat. Jangan mengulang nomor telepon, kode pairing, token, atau secret yang user tulis. Untuk fitur yang tidak ada, jelaskan batasnya dan berikan perintah/flow yang benar-benar tersedia. Jangan mengaku sudah melakukan tool jika belum. Akses hanya untuk owner.';
const history = new Map();
const moderationCounts = new Map();
const mediaCommands = new Set(['play','mp3','tt','hd','hdv','sa','brat','bratpjg','genefoto']);
const historyCommands = new Set(['riwayat','history','hapus','hapussemua','beresi']);
const MB = 1024 * 1024;
const flagOn = value => !/^(0|false|off|none|no)$/i.test(String(value ?? '1').trim());
/** Jam yang bisa disuntik (fungsi | Date | ISO | kosong) supaya aksi owner bisa dites deterministik. */
function isoAt(now) {
  try {
    if (typeof now === 'function') return new Date(now()).toISOString();
    if (now instanceof Date) return now.toISOString();
    if (typeof now === 'string' && now.trim()) return new Date(now).toISOString();
    if (typeof now === 'number' && Number.isFinite(now)) return new Date(now).toISOString();
  } catch { /* jatuh ke jam nyata */ }
  return new Date().toISOString();
}
/** Metadata unduhan terakhir per chat: dipakai /lirik supaya tidak perlu probing ulang. */
const lastMediaMeta = new Map();
function rememberMediaMeta(chatId, summary) {
  const seed = [summary?.video, summary?.audio].find(row => row?.ok);
  if (!seed) return;
  lastMediaMeta.set(String(chatId), {
    title: seed.title || '', durationSeconds: seed.durationSeconds || null,
    resolution: seed.resolution || null, sizeBytes: seed.sizeBytes || null, at: Date.now(),
  });
  if (lastMediaMeta.size > 200) lastMediaMeta.delete(lastMediaMeta.keys().next().value);
}
const mbOf = bytes => (Number(bytes || 0) / MB).toFixed(1);
const downloadRoot = (env = process.env) => path.resolve(String(env.DOWNLOAD_ROOT_DIR || 'data/downloads'));
const dateId = value => { try { return new Intl.DateTimeFormat('id-ID', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Jakarta' }).format(new Date(value)); } catch { return 'tanggal tidak jelas'; } };

export function safePublicHttps(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('URL tidak valid.'); }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || isIP(host) || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('Pakai URL HTTPS publik yang valid.');
  return url;
}
async function fetchText(url, fetchImpl) {
  const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(12000), headers: { 'user-agent': 'NilaStoreTelegramAgent/1.0' } });
  if (!response.ok) throw new Error(`Situs merespons HTTP ${response.status}.`);
  const size = Number(response.headers.get('content-length') || 0);
  if (size > MAX_PAGE) throw new Error('Halaman terlalu besar untuk dibaca.');
  const text = await response.text();
  if (text.length > MAX_PAGE) throw new Error('Halaman terlalu besar untuk dibaca.');
  return text;
}
function plainText(html) { return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim(); }
async function runTool(text, fetchImpl, now) {
  const trimmed = text.trim();
  if (/\b(jam berapa|waktu sekarang|tanggal sekarang|waktu saat ini)\b/i.test(trimmed) || /^\/?waktu\b/i.test(trimmed)) return new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeStyle: 'medium', timeZone: 'Asia/Jakarta' }).format(now());
  const site = trimmed.match(/^(?:cek|periksa|buka) website\s+(https:\/\/\S+)/i);
  if (site) {
    const url = safePublicHttps(site[1]);
    const html = await fetchText(url.href, fetchImpl);
    const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim();
    return `Website: ${url.hostname}\nJudul: ${title || 'tidak tersedia'}\nIsi: ${plainText(html).slice(0, 1800) || 'Tidak ada teks yang dapat dibaca.'}`;
  }
  const github = trimmed.match(/^(?:baca github|baca file)\s+(https:\/\/raw\.githubusercontent\.com\/\S+)/i);
  if (github) {
    const url = safePublicHttps(github[1]);
    if (url.hostname !== 'raw.githubusercontent.com') throw new Error('Hanya raw.githubusercontent.com yang diizinkan.');
    const text = await fetchText(url.href, fetchImpl);
    return `Isi file GitHub (cuplikan):\n${text.slice(0, 3500)}`;
  }
  return null;
}
function commandOf(text) {
  // /menu, !menu, dan .menu harus masuk ke handler yang sama.
  const parsed = parseCommand(text);
  return parsed ? { name: parsed.name, arg: parsed.args } : null;
}
async function remember(key, role, content, persist = false) {
  const rows = history.get(key) || [];
  rows.push({ role, content: String(content).slice(0, 4000) });
  const compact = rows.slice(-8); history.set(key, compact);
  if (persist) await setTelegramMemory(key, compact);
  if (history.size > 500) history.delete(history.keys().next().value);
}
function formatResearchTime(date) { return new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Jakarta' }).format(date); }
function formatElapsed(ms) { return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} detik`; }
function mathResult(expression) {
  const source = String(expression || '').replace(/\s+/g, '');
  const tokens = source.match(/\d+(?:\.\d+)?|[()+\-*/%]/g) || [];
  if (!source || tokens.join('') !== source || tokens.length > 100) throw new Error('Ekspresi tidak valid.');
  let p = 0;
  const factor = () => { if (tokens[p] === '-') { p++; return -factor(); } if (tokens[p] === '(') { p++; const v = sum(); if (tokens[p++] !== ')') throw Error(); return v; } const v = Number(tokens[p++]); if (!Number.isFinite(v)) throw Error(); return v; };
  const product = () => { let v = factor(); while (['*','/','%'].includes(tokens[p])) { const op = tokens[p++], r = factor(); if ((op === '/' || op === '%') && r === 0) throw Error(); v = op === '*' ? v*r : op === '/' ? v/r : v%r; } return v; };
  const sum = () => { let v = product(); while (tokens[p] === '+' || tokens[p] === '-') { const op = tokens[p++], r = product(); v = op === '+' ? v+r : v-r; } return v; };
  const value = sum(); if (p !== tokens.length || !Number.isFinite(value)) throw Error('Ekspresi tidak valid.'); return value;
}
const menuList = names => [...names].map(name => `/${name}`).join(', ');
function menuText() {
  return ['TOKO DIGITAL LINA BOT · menu', '', 'AI owner: /ai (v1 Gemini, v2 Groq, v3 OpenRouter)' , 'Owner: /o, /keys, /usekey-v1-1, /useprovider-v1, /useprovider-auto (v1 Gemini, v2 Groq, v3 OpenRouter)', 'Kemampuan & batas nyata: /capabilities', 'Pencarian: /search, /ytmch (kolase thumbnail + tautan YouTube), /ytmusicsearch', 'Media: /play (MP4 → MP3 → lirik .lrc otomatis kalau ketemu), ' + menuList([...mediaCommands].filter(name => name !== 'play')),
  'Download: /play <tautan> [1080p|720p|480p|360p|240p|144p] · /tt <tautan> TikTok/Shorts (MP4 + MP3 + lirik) · /mp3 <tautan> (durasi bebas sampai 80 MB) · /lirik <judul - artis | tautan | lirik yang ditempel> → file .lrc · cek: /cekdownloader (tool, cookies, curl_cffi, jalur aktif) · /antrean (job + batas)',
  'Bersih-bersih: /riwayat (12 unduhan terakhir + file yang masih di server), /hapus <nomor>, /hapussemua ya, /beresi (sapu file sisa tanpa riwayat), /cekdisk (pemakaian ruang), /bersihin lalu /bersihin ya (hapus yatim + kadaluarsa, aman untuk data/)',
  'Voucher & give: /addcode (alias /kode: list/tambah/hapus/tanya-jawab), /give saldo|kode|tier|anime|info <userId> ...', 'Anime (owner saja): /anime [kategori], /reqanime <nama>, /animes',
  'Batas unduh: MP3 bebas durasi maksimal 80 MB, MP4 ikut batas standar Telegram 50 MB (kualitas diturunkan otomatis agar pasti terkirim); di bot WhatsApp target MP4 longgar sampai 180 MB', 'Utilitas: /ping, /infocuaca, /artikan, /kamus, /math', 'Riset: /search <topik>, /riset-terakhir; /lupamemori menghapus backup teks pribadi.', 'Game: /tebakkata, /asahotak, /tebakibukota, /tebakbendera, /susunkata, /tebakbom, /nyerah, /tictactoe, /ulartangga, /wordle, /truthordare', 'Agent ini hanya membalas chat pribadi OWNER_CHAT_ID.', '', 'Kirim fitur media dengan format /command <teks/tautan>. Untuk /hd, /hdv, /sa balas foto/video.'].join('\n');
}
async function telegramCall(token, method, payload, fetchImpl) {
  if (!token) throw new Error('TELEGRAM_OWNER_BOT_TOKEN belum disetel.');
  const response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(`Telegram API ${method} gagal${response.status ? ` (HTTP ${response.status})` : ''}.`);
  return data.result;
}
async function readTelegramMedia(message, token, fetchImpl) {
  const source = message?.photo?.at(-1) || message?.video || message?.document;
  const fileId = source?.file_id;
  if (!fileId) throw new Error('Balas foto/video yang ingin diproses.');
  const maxInput = Math.min(MAX_TELEGRAM_FILE, getResourceLimits().maxInputBytes);
  if (Number(source.file_size || 0) > maxInput) throw new Error('File Telegram melewati batas input server.');
  const info = await telegramCall(token, 'getFile', { file_id: fileId }, fetchImpl);
  if (!info?.file_path) throw new Error('Telegram tidak memberi path media.');
  const url = `https://api.telegram.org/file/bot${token}/${info.file_path}`;
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(30000), redirect: 'error' });
  if (!response.ok) throw new Error('Gagal mengambil media dari Telegram.');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > Math.min(MAX_TELEGRAM_FILE, getResourceLimits().maxInputBytes)) throw new Error('File Telegram kosong atau melewati batas input server.');
  return buffer;
}
async function rememberDownloads(chatId, source, summary = {}, env = process.env) {
  const rows = [];
  if (summary.video) rows.push({ kind: 'mp4', sizeBytes: summary.video.sizeBytes, status: summary.video.ok ? 'sent' : summary.video.blocked === 'send_limit' ? 'stored' : 'failed', path: summary.video.outboxPath || summary.video.archivedPath, source });
  if (summary.audio) rows.push({ kind: 'mp3', sizeBytes: summary.audio.sizeBytes, status: summary.audio.ok ? 'sent' : summary.audio.blocked === 'send_limit' ? 'stored' : 'failed', path: summary.audio.outboxPath || summary.audio.archivedPath, source });
  if (summary.lyrics?.ok) rows.push({ kind: 'lirik', sizeBytes: summary.lyrics.bytes, status: 'sent', source });
  if (!rows.length) return null;
  try { return await recordDownloadHistory(chatId, rows, { env }); } catch { return null; }
}
async function historyReply(chatId, env = process.env) {
  const data = await listDownloadHistory(chatId, { env, limit: 12 });
  if (!data.total) return 'RIWAYAT UNDUHAN · kosong\nBelum ada unduhan yang tercatat dari akun ini. Setelah bot mengirim file, rinciannya muncul di sini.\nPerintah: .hapus <nomor> · .hapussemua · .beresi';
    const lines = data.entries.map((row, index) => `${index + 1}. ${row.kind.toUpperCase()} · ${mbOf(row.sizeBytes)} MB · ${row.status === 'failed' ? '❌ gagal' : row.status === 'stored' ? '📦 masih di server' : '✅ terkirim'}${row.path && row.status === 'sent' ? ' (+arsip di server)' : ''} · ${dateId(row.createdAt)}${row.title ? ` · ${row.title}` : ''}`);
  return `RIWAYAT UNDUHAN · 12 terbaru dari ${data.total}\n${lines.join('\n')}\n\n📦 File di server: ${data.storedCount} (${mbOf(data.storedBytes)} MB)\nHapus: .hapus <nomor> atau .hapussemua (file ikutan terhapus permanen, bukan cuma riwayat)`;
}
async function deleteReply(chatId, numbers, env = process.env) {
  const root = downloadRoot(env);
  const result = await deleteDownloadHistory(chatId, { numbers }, {
    env,
    removeFile: file => deleteDownloadedFile(file, { rootDir: root }),
  });
  if (result.removedEntries) return `🗑️ TERHAPUS · ${result.removedEntries} entri riwayat (${result.scope})\nFile dihapus permanen: ${result.filesDeleted}${result.missingFiles ? ` · sudah tidak ada: ${result.missingFiles}` : ''}${result.failed ? ` · gagal: ${result.failed}` : ''}\nRuang dibebaskan: ${mbOf(result.freedBytes)} MB\nSisa riwayat kamu: ${result.remaining} entri`;
  return `Tidak ada yang dihapus: ${result.note || 'nomor tidak ditemukan'}. Ketik .riwayat untuk melihat nomor yang benar.`;
}
async function deleteAllReply(chatId, confirmed, env = process.env) {
  if (confirmed !== 'ya') {
    const data = await listDownloadHistory(chatId, { env, limit: 1 });
    if (!data.total) return 'Riwayat unduhan kamu sudah kosong. Tidak ada file yang dihapus.';
    return `⚠️ KONFIRMASI\nIni akan menghapus PERMANEN ${data.total} entri riwayat kamu + ${data.storedCount} file di server (${mbOf(data.storedBytes)} MB). File yang sudah terkirim ke chat tidak ikut terhapus dari chat.\nKirim: .hapussemua ya`;
  }
  const root = downloadRoot(env);
  const result = await deleteDownloadHistory(chatId, 'all', { env, removeFile: file => deleteDownloadedFile(file, { rootDir: root }) });
  return `🗑️ RIWAYAT DIBERSIHKAN · ${result.removedEntries} entri\nFile terhapus permanen: ${result.filesDeleted} · ruang bebas: ${mbOf(result.freedBytes)} MB\nCatatan: riwayat user lain tidak disentuh, folder data/ aman.`;
}
async function sweepReply(env = process.env) {
  const root = downloadRoot(env);
  const { readdir, stat } = await import('node:fs/promises');
  const walk = async dir => {
    const out = [];
    for (const name of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, name.name);
      if (name.isDirectory()) out.push(...await walk(full));
      else if (name.isFile()) out.push({ path: full, mtimeMs: (await stat(full).catch(() => null))?.mtimeMs || 0 });
    }
    return out;
  };
  const { sweepDownloadFiles } = await import('./store-state.js');
  const result = await sweepDownloadFiles({
    env,
    downloadRoot: root,
    listFiles: async () => walk(root),
    removeFile: file => deleteDownloadedFile(file, { rootDir: root }),
  });
  return `🧹 BERES-BERES FILE SISA\nFile tanpa riwayat (>24 jam) dihapus: ${result.removedCount} · ruang bebas: ${mbOf(result.freedBytes)} MB\nTetap dipertahankan: ${result.keptTracked} masih tercatat riwayat, ${result.keptYoung} masih baru.`;
}
async function sendFile(sendMedia, chatId, method, buffer, filename, mime, caption, replyTo) {
  if (Buffer.byteLength(buffer) > 50 * 1024 * 1024) throw new Error('File melebihi batas kirim Telegram 50 MB.');
  if (!sendMedia) throw new Error('Pengiriman media Telegram belum dikonfigurasi.');
  return sendMedia(chatId, { method, buffer, filename, mime, caption: String(caption || '').slice(0, 900), replyTo });
}
function downloadErrorReason(error) {
  return String(error?.message || 'gagal')
    .replace(/https?:\/\/\S+/gi, '[tautan disamarkan]')
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]')
    .replace(/\b([A-Z0-9_]*(?:TOKEN|API[_-]?KEY|PASSWORD|SECRET)[A-Z0-9_]*)\s*[:=]\s*[^\s,;]+/gi, '$1=[disamarkan]')
    .replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}
function cleanReason(error) {
  return String(error?.message || error || 'gagal')
    .replace(/https?:\/\/\S+/gi, '[tautan disamarkan]')
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]')
    .replace(/\b([A-Z0-9_]*(?:TOKEN|API[_-]?KEY|PASSWORD|SECRET)[A-Z0-9_]*)\s*[:=]\s*[^\s,;]+/gi, '$1=[disamarkan]')
    .replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}
/**
 * Caption file yang dikirim: judul + durasi + kualitas + ukuran.
 * Permintaan user: "kelihatan durasinya" + "HD". Aman: tanpa path server, tanpa token.
 */
function mediaCaption(file, fallbackTitle) {
  const size = mbOf(file?.sizeBytes || Buffer.byteLength(file?.buffer || ''));
  const qualityLine = [formatDuration(file?.durationSeconds), file?.resolution ? String(file.resolution).replace(/x/i, '×') : null]
    .filter(Boolean).join(' · ');
  return [
    file?.title || fallbackTitle,
    qualityLine,
    `${size} MB`,
    file?.sendLimitNotice,
    file?.qualityNote,
  ].filter(Boolean).join('\n');
}

/**
 * Alasan kegagalan per jalur dengan bahasa yang jujur:
 * layanan online tidak disalahkan kalau memang tidak dikonfigurasi/tidak dipakai,
 * dan penyebab lokal (403, cookies, curl_cffi, durasi) dijelaskan apa adanya.
 */
function failureReasons(summary, { wantVideo = true } = {}) {
  const rows = [];
  const paths = kind => {
    const raw = summary[kind]?.raw || {};
    const online = String(raw.primaryError?.message || raw.primaryError || '');
    const local = String(raw.fallbackError?.message || raw.fallbackError || '');
    const notConfigured = /NAZE_API_KEY|belum dikonfigurasi|tidak tersedia|not configured/i.test(online);
    const onlineLabel = notConfigured
      ? 'Layanan online tidak dipakai (NaZe tidak dikonfigurasi/diopt-out owner)'
      : `Layanan online: ${cleanReason(online || 'gagal')}`;
    const localLabel = local ? `downloader lokal: ${cleanReason(local)}` : 'downloader lokal: tidak menghasilkan file';
    return `${onlineLabel}; ${localLabel}`;
  };
  if (wantVideo && summary.video && !summary.video.ok) rows.push(`MP4 - ${paths('video')}`);
  if (summary.audio && !summary.audio.ok) rows.push(`MP3 - ${paths('audio')}`);
  return rows;
}

async function downloadWithFallback(primary, fallback, kind) {
  try { return await primary(); }
  catch (primaryError) {
    try { return await fallback(); }
    catch (fallbackError) {
      const online = downloadErrorReason(primaryError), local = downloadErrorReason(fallbackError);
      throw new Error(`${kind} gagal. Layanan online: ${online}; downloader lokal: ${local}.`);
    }
  }
}
/* ══ Batch 2 · alur owner: /addcode, /give, foto anime ═══════════════════
   State alur hanya di RAM (map), milik chat owner, kedaluwarsa 10 menit,
   dan tidak pernah berisi token/secret. ═══════════════════════════════ */
const ownerFlows = new Map();
const OWNER_FLOW_TTL_MS = 10 * 60 * 1000;
function flowGet(chatId) {
  const row = ownerFlows.get(String(chatId));
  if (!row) return null;
  if (Date.now() - Number(row.createdAt || 0) > OWNER_FLOW_TTL_MS) { ownerFlows.delete(String(chatId)); return null; }
  return row;
}
function flowSet(chatId, value) { ownerFlows.set(String(chatId), { ...value, createdAt: Date.now() }); return value; }
function flowClear(chatId) { ownerFlows.delete(String(chatId)); }
export function resetOwnerFlows() { ownerFlows.clear(); }
const TIER_KEYS = Object.keys(MEMBERSHIP_TIERS).filter(key => MEMBERSHIP_TIERS[key].aktif === true);
const tierListText = () => Object.entries(MEMBERSHIP_TIERS)
  .map(([key, row]) => `  · ${key} — ${row.label}${row.aktif === true ? ` (${row.discountPercent}% diskon, ${row.days} hari, ${row.priceIDR ? `Rp${row.priceIDR}` : 'harga belum ditetapkan'})` : ` (NONAKTIF: ${row.alasan || 'menunggu keputusan owner'})`}`)
  .join('\n');

function addcodeHelp() {
  return [
    'ADDCODE · buat kode voucher (khusus owner)',
    '',
    'Cara cepat (satu baris):',
    '  /addcode saldo BONUS10K 10000 5        → saldo Rp10.000, 5x pakai',
    '  /addcode diskon HEMAT15 15 30          → diskon 15%, 30 hari',
    '  /addcode tier PRO30 pro                → paket Pro 30 hari',
    '  /addcode list                          → daftar kode + pemakaian',
    '  /addcode hapus BONUS10K                → hapus kode dari database',
    '  /addcode                               → isi pertanyaan bertahap',
    '',
    'Aturan: kode 4-40 karakter (A-Z 0-9 - _), nominal bulat polos (10000, bukan "5.000"), maksimal Rp1.000.000 per kode, semua tercatat audit.',
    'Catatan: perintah Telegram tidak boleh memakai tanda "+" pada namanya, jadi pakai /addcode (bukan /+kode).',
  ].join('\n');
}

function giveHelp() {
  return [
    'GIVE · owner memberikan manual ke user (hanya bot owner)',
    '',
    '  /give saldo 123456789 25000 [catatan]   → tambah saldo',
    '  /give kode 123456789 10000 [KODE]       → buat kode 1x pakai khusus user itu',
    '  /give tier 123456789 pro [hari]         → beri/panjang paket (hari ditumpuk)',
    '  /give anime 123456789 waifu             → kirim foto + beri akses anime 30 hari',
    '  /give info 123456789                    → cek saldo, paket, akses anime',
    '',
    `Paket yang aktif:\n${tierListText()}`,
    '',
    'Target wajib user yang pernah menghubungi bot. Setiap perintah menampilkan rincian dulu dan dijalankan setelah kamu balas "ya".',
  ].join('\n');
}

function animeHelp() {
  return [
    'FOTO ANIME · hanya bot owner',
    '',
    '  /anime [kategori]   → acak dari nekos.best (kredit artist + sumber selalu ditempel)',
    '  /reqanime <nama>    → cari karakter lewat Jikan/MyAnimeList',
    '  /animes             → daftar kategori yang tersedia',
    '',
    'Batas: gambar maksimal ±6 MB, sisi terpanjang diturunkan ke 1280 px, cooldown per chat (default 20 detik).',
    'Sumber: hanya nekos.best (kategori) dan Jikan/MyAnimeList (cari nama). Tidak scraping Pinterest/Google.',
  ].join('\n');
}

function animeRequest({ chatId, env, fetchImpl, sendMedia, sendMessage, replyTo, name, arg }) {
  const mode = name === 'reqanime' ? 'name' : 'category';
  const value = String(arg || '').trim();
  if (mode === 'name' && value.length < 2) return Promise.resolve('Format: /reqanime <nama karakter> (contoh: /reqanime Sayuri).');
  if (mode === 'name' && value.length > 60) return Promise.resolve('Nama karakter terlalu panjang (maks 60 karakter).');
  const cooldown = checkAnimeCooldown(chatId, { env });
  if (!cooldown.allowed) return Promise.resolve(`Tunggu ${cooldown.waitSeconds} detik sebelum request anime lagi (pelindung server 1 GB RAM).`);
  return withResourceJob(async () => {
    const services = { env, fetchImpl: fetchImpl || globalThis.fetch, importSharp: () => import('sharp') };
    const result = mode === 'name'
      ? await fetchAnimeByName({ query: value, ...services })
      : await fetchCategoryAnime({ category: value || 'waifu', ...services });
    if (!result?.ok) throw Object.assign(new Error(result?.error || 'Sumber tidak mengirim hasil.'), { animeFailed: true });
    if (!Buffer.isBuffer(result.buffer) || !result.buffer.length) throw new Error('Sumber mengirim hasil kosong.');
    markAnimeCooldown(chatId);
    if (!sendMedia) return `Foto ${result.category} siap (±${mbOf(result.bytes)} MB), tetapi pengiriman media tidak tersedia di jalur ini.\n${result.credit}`;
    await sendFile(sendMedia, chatId, 'sendPhoto', result.buffer, `${String(result.category).replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || 'anime'}.jpg`, result.mime || 'image/jpeg', result.credit, replyTo);
    return `✅ Foto anime terkirim (${mbOf(result.bytes)} MB${result.downscaled ? ', sudah diperkecil ke ≤1280 px' : ''}).\n${result.note ? `ℹ️ ${result.note}\n` : ''}👤 ${result.artist || result.name || 'kredit lihat caption'}`;
  }, 'anime', { owner: true, env, ...mediaQueueOptionsFor(sendMessage, chatId, 'foto anime') });
}

function mediaQueueOptionsFor(sendMessage, chatId, label) {
  return {
    onQueued: ({ position, reason, minFreeDiskBytes }) => Promise.resolve(sendMessage?.(chatId,
      `Permintaan ${label} masuk antrean #${position}${reason === 'disk' ? ` (menunggu ruang disk minimal ${Math.round((minFreeDiskBytes || 0) / MB)} MB)` : ''}. Bot lanjut otomatis.`)).catch(() => {}),
  };
}

async function addcodeCommand({ chatId, arg, env, userId }) {
  const parts = String(arg || '').trim().split(/\s+/).filter(Boolean);
  const head = (parts[0] || '').toLowerCase();
  if (!parts.length) {
    const started = flowSet(chatId, { kind: 'addcode', step: 'ask-kind', data: {}, env });
    return addcodeAskText(started);
  }
  if (head === 'list') {
    const rows = await listRedeemCodes({ env, limit: 30 });
    if (!rows.length) return 'ADDCODE LIST · belum ada kode voucher tersimpan.\nBuat dengan /addcode (tanya-jawab) atau /addcode saldo <KODE> <nominal> [kali pakai].';
    return `ADDCODE · ${rows.length} kode\n` + rows.map(row => {
      const detail = row.kind === 'saldo' ? `Rp${(row.amountIDR || 0).toLocaleString('id-ID')}`
        : row.kind === 'tier' ? `paket ${row.tier}${row.days ? ` ${row.days} hari` : ''}`
          : `diskon ${row.discountPercent || 0}%${row.days ? ` ${row.days} hari` : ''}`;
      return `  · ${row.code} · ${row.kind} · ${detail} · dipakai ${row.used || 0}/${row.maxUses}${row.restrictUserId ? ` · khusus ${row.restrictUserId}` : ''}${row.source === 'env' ? ' · dari env' : ''}`;
    }).join('\n');
  }
  if (head === 'hapus' || head === 'delete') {
    if (!parts[1]) return 'Format: /addcode hapus <KODE>.';
    const result = await deleteRedeemCode(parts[1], userId, { env });
    return result.removed ? `🗑 Kode ${result.code} dihapus dari database (pemakaian lama tetap tercatat di audit).` : `Kode tidak dihapus: ${result.reason}`;
  }
  if (head === 'batal') { flowClear(chatId); return 'Alur /addcode dibatalkan.'; }
  const kinds = { saldo: 'saldo', diskon: 'diskon', tier: 'tier' };
  if (kinds[head]) {
    const kind = kinds[head];
    const code = parts[1];
    const third = parts[2];
    const fourth = parts[3];
    const fifth = parts[4];
    if (!code) return addcodeHelp();
    try {
      let row;
      if (kind === 'saldo') row = await addRedeemCode({ code, kind, amount: third, maxUses: Number(fourth) || 1, actorId: userId, overwrite: true }, { env, now: new Date().toISOString() });
      else if (kind === 'diskon') row = await addRedeemCode({ code, kind, percent: third, days: Number(fourth) || 30, maxUses: Number(fifth) || 1, actorId: userId, overwrite: true }, { env, now: new Date().toISOString() });
      else row = await addRedeemCode({ code, kind, tier: third, days: Number(fourth) || undefined, maxUses: Number(fifth) || 1, actorId: userId, overwrite: true }, { env, now: new Date().toISOString() });
      const human = row.kind === 'saldo' ? `Rp${(row.amountIDR || 0).toLocaleString('id-ID')}` : row.kind === 'tier' ? `paket ${row.tier} ${row.days} hari` : `diskon ${row.discountPercent}% ${row.days} hari`;
      return `💾 Kode ${row.code} tersimpan di data/telegram-store.json (${human}, ${row.maxUses}x pakai).\nBerlaku tanpa restart bot. Daftar: /addcode list`;
    } catch (error) {
      return `Kode tidak disimpan: ${error?.message || 'gagal'}`;
    }
  }
  return addcodeHelp();
}

const ADDCODE_ORDER = {
  saldo: ['ask-kind', 'ask-amount', 'ask-code', 'ask-uses'],
  diskon: ['ask-kind', 'ask-percent', 'ask-days', 'ask-code', 'ask-uses'],
  tier: ['ask-kind', 'ask-tier', 'ask-days', 'ask-code', 'ask-uses'],
};
function addcodeStepLabel(flow) {
  const order = ADDCODE_ORDER[flow.data?.kind] || ADDCODE_ORDER.saldo;
  const index = order.indexOf(flow.step);
  return index >= 0 ? `Langkah ${index + 1}/${order.length}` : 'Langkah terakhir';
}
const ADDCODE_STEPS = {
  'ask-kind': flow => {
    const map = { saldo: 'saldo', diskon: 'diskon', tier: 'tier', 1: 'saldo', 2: 'diskon', 3: 'tier' };
    const kind = map[String(flow.text || '').trim().toLowerCase()];
    if (!kind) return { ask: 'Pilih salah satu: saldo, diskon, atau tier. (batal untuk berhenti)' };
    flow.data.kind = kind;
    flow.step = kind === 'saldo' ? 'ask-amount' : kind === 'diskon' ? 'ask-percent' : 'ask-tier';
    return { next: true };
  },
  'ask-amount': flow => {
    // INI PENYEBAB ERROR "10000 ditolak": nilai dibaca lalu dibandingkan sebagai string,
    // atau parser berbeda dipakai. Sekarang: pakai parser tunggal, bandingkan angka,
    // dan pesan error selalu menyebut angka yang terbaca.
    try {
      flow.data.amount = String(parsePlainAmountCheck(flow.text, {
        minIDR: addcodeMinIDR(flow.env || {}), maxIDR: addcodeMaxIDR(flow.env || {}), label: 'Nominal saldo',
      }));
    } catch (error) {
      return { ask: `Nominal ditolak: ${error.message}\nBalas "batal" untuk berhenti, atau kirim angka lagi (contoh: 10000).` };
    }
    flow.step = 'ask-code';
    return { next: true };
  },
  'ask-percent': flow => {
    const percent = Number(String(flow.text).trim());
    if (!Number.isInteger(percent) || percent < 1 || percent > 90) return { ask: 'Diskon harus angka bulat 1-90 (persen).' };
    flow.data.percent = String(percent);
    flow.step = 'ask-days';
    return { next: true };
  },
  'ask-days': flow => {
    const raw = String(flow.text).trim();
    if (raw && !raw.toLowerCase().startsWith('batal') && !/^(ya|ok)$/i.test(raw)) {
      const days = Number(raw);
      if (!Number.isInteger(days) || days < 1 || days > 3650) return { ask: 'Hari harus angka bulat 1-3650, atau balas "ya" untuk 30 hari.' };
      flow.data.days = String(days);
    } else flow.data.days = '30';
    flow.step = 'ask-code';
    return { next: true };
  },
  'ask-tier': flow => {
    const tier = String(flow.text).trim().toLowerCase();
    if (!MEMBERSHIP_TIERS[tier]) return { ask: `Paket tidak dikenal. Pilihan aktif: ${TIER_KEYS.join(', ')}.` };
    if (MEMBERSHIP_TIERS[tier].aktif !== true) return { ask: `Paket ${MEMBERSHIP_TIERS[tier].label} belum diaktifkan (${MEMBERSHIP_TIERS[tier].alasan || 'menunggu keputusan owner'}). Pilih: ${TIER_KEYS.join(', ')}.` };
    flow.data.tier = tier;
    flow.data.days = String(flow.data.days || MEMBERSHIP_TIERS[tier].days || 30);
    flow.step = 'ask-code';
    return { next: true };
  },
  'ask-code': flow => {
    const code = String(flow.text).trim().toUpperCase();
    if (!/^[A-Z0-9_-]{4,40}$/.test(code)) return { ask: 'Kode harus 4-40 karakter (A-Z, 0-9, -, _). Contoh: BONUS10K.' };
    flow.data.code = code;
    flow.step = 'ask-uses';
    return { next: true };
  },
  'ask-uses': flow => {
    const raw = String(flow.text).trim();
    if (raw && !/^(ya|ok)$/i.test(raw)) {
      const uses = Number(raw);
      if (!Number.isInteger(uses) || uses < 1 || uses > 100000) return { ask: 'Batas pakai harus angka 1-100000, atau balas "ya" untuk 1x pakai.' };
      flow.data.maxUses = String(uses);
    } else flow.data.maxUses = '1';
    flow.step = 'confirm';
    return { next: true };
  },
  'confirm': async flow => {
    const yes = /^(ya|y|ok|ya bro|setuju)$/i.test(String(flow.text).trim());
    if (!yes) { flowClear(flow.chatId); return { reply: 'Kode tidak disimpan (bukan "ya"). Jalankan /addcode lagi untuk mulai ulang.' }; }
    const data = flow.data;
    try {
      const row = await addRedeemCode({
        code: data.code, kind: data.kind, amount: data.amount, percent: data.percent, tier: data.tier,
        days: data.days ? Number(data.days) : undefined, maxUses: Number(data.maxUses) || 1, actorId: flow.userId, overwrite: true,
      }, { env: flow.env, now: new Date().toISOString() });
      flowClear(flow.chatId);
      const human = row.kind === 'saldo' ? `Rp${(row.amountIDR || 0).toLocaleString('id-ID')}` : row.kind === 'tier' ? `paket ${row.tier} ${row.days} hari` : `diskon ${row.discountPercent}% ${row.days} hari`;
      return { reply: `💾 Kode ${row.code} tersimpan (${human}, ${row.maxUses}x pakai) di data/telegram-store.json. Langsung aktif, tanpa restart.\nDaftar: /addcode list · hapus: /addcode hapus ${row.code}` };
    } catch (error) {
      flowClear(flow.chatId);
      return { reply: `Kode tidak disimpan: ${error?.message || 'gagal'}` };
    }
  },
};

// Semua validasi nominal memakai satu fungsi (store-state.parsePlainAmount) supaya
// tidak ada lagi kasus "angka bulat valid malah ditolak" karena dua parser berbeda.
function parsePlainAmountCheck(value, { minIDR = 1, maxIDR = 1000000, label = 'Nominal' } = {}) {
  return parsePlainAmount(value, { minIDR, maxIDR, label });
}
const addcodeMinIDR = env => Number(env.ADDCODE_MIN_IDR ?? 1000);
const addcodeMaxIDR = env => Number(env.ADDCODE_MAX_IDR || 1000000);

function addcodeAskText(flow) {
  const d = flow.data || {};
  const tag = addcodeStepLabel(flow);
  const min = d.kind ? addcodeMinIDR(flow.env || {}) : 1000;
  const max = d.kind ? addcodeMaxIDR(flow.env || {}) : 1000000;
  if (flow.step === 'ask-kind') return `ADDCODE ${tag} · pilih jenis:\n  saldo → menambah saldo saat redeem\n  diskon → potongan harga berbatas waktu\n  tier → memberi paket langganan\n\nBalas satu kata (contoh: saldo). Balas "batal" untuk berhenti.`;
  if (flow.step === 'ask-amount') return `ADDCODE ${tag} — Nominal saldo (Rp${min.toLocaleString('id-ID')}–Rp${max.toLocaleString('id-ID')}):\nTulis angka bulat saja, contoh: 10000 (jangan "10.000").`;
  if (flow.step === 'ask-percent') return `ADDCODE ${tag} — Persen diskon (1–90):\nContoh: 15`;
  if (flow.step === 'ask-tier') return `ADDCODE ${tag} — Pilih paket:\n${tierListText()}\n\nBalas nama paketnya (contoh: pro).`;
  if (flow.step === 'ask-days') return `ADDCODE ${tag} — Masa berlaku berapa hari?\nBalas angka (1–3650) atau "ya" untuk 30 hari.`;
  if (flow.step === 'ask-code') return `ADDCODE ${tag} — Kunci kode 4–40 karakter (A-Z, 0-9, -, _):\nContoh: ${d.kind === 'saldo' ? 'BONUS10K' : d.kind === 'diskon' ? 'HEMAT15' : 'PRO30'}`;
  if (flow.step === 'ask-uses') return `ADDCODE ${tag} — Berapa kali bisa dipakai?\nBalas angka (1–100000) atau "ya" untuk 1x.`;
  if (flow.step === 'confirm') {
    const human = d.kind === 'saldo' ? `Rp${Number(d.amount || 0).toLocaleString('id-ID')}` : d.kind === 'tier' ? `paket ${d.tier} ${d.days} hari` : `diskon ${d.percent}% ${d.days} hari`;
    return `ADDCODE — CEK LAGI\n  Kode : ${d.code}\n  Isi  : ${human}\n  Pakai: ${d.maxUses}x\n\nBalas "ya" untuk simpan, atau apa pun untuk batal.`;
  }
  return 'Alur /addcode tidak dikenali; ketik /addcode untuk mulai ulang.';
}

async function addcodeFlowStep({ chatId, userId, env, text }) {
  const flow = flowGet(chatId);
  if (!flow || flow.kind !== 'addcode') return null;
  flow.text = String(text || '').trim();
  flow.chatId = String(chatId); flow.userId = String(userId); flow.env = env;
  if (/^batal$/i.test(flow.text)) { flowClear(chatId); return 'Alur /addcode dibatalkan.'; }
  const handler = ADDCODE_STEPS[flow.step];
  if (!handler) { flowClear(chatId); return 'Alur /addcode kedaluwarsa. Jalankan /addcode lagi.'; }
  const outcome = await handler(flow);
  if (outcome?.reply) return outcome.reply;
  if (flow.step === 'confirm') { ownerFlows.set(String(chatId), flow); return addcodeAskText(flow); }
  ownerFlows.set(String(chatId), flow);
  if (outcome?.ask) return outcome.ask;
  return addcodeAskText(flow);
}

const GIVE_KINDS = new Set(['saldo', 'tier', 'kode', 'anime', 'info']);
function givePreview({ kind, target, rest, env }) {
  const parts = String(rest || '').trim().split(/\s+/).filter(Boolean);
  if (!/^\d{3,20}$/.test(target || '')) return { error: 'ID Telegram harus angka, contoh: /give saldo 123456789 25000.' };
  if (kind === 'saldo') {
    const amount = parts[0];
    try { parsePlainAmountCheck(amount); } catch (error) { return { error: `Nominal ditolak: ${error.message}` }; }
    const value = Number(amount);
    const max = Number(env.ADD_SALDO_MAX_IDR || 1000000);
    if (value > max) return { error: `Nominal maksimal ${max.toLocaleString('id-ID')} per perintah.` };
    return { label: `Tambah saldo Rp${value.toLocaleString('id-ID')} untuk user ${target}`, action: { kind, target, amount: value, note: parts.slice(1).join(' ').slice(0, 80) } };
  }
  if (kind === 'tier') {
    const tier = (parts[0] || '').toLowerCase();
    if (!MEMBERSHIP_TIERS[tier]) return { error: `Paket tidak dikenal. Pilihan aktif: ${TIER_KEYS.join(', ')}.` };
    if (MEMBERSHIP_TIERS[tier].aktif !== true) return { error: `Paket ${MEMBERSHIP_TIERS[tier].label} belum diaktifkan (${MEMBERSHIP_TIERS[tier].alasan || 'menunggu keputusan owner'}).` };
    const days = parts[1] ? Number(parts[1]) : MEMBERSHIP_TIERS[tier].days;
    if (!Number.isInteger(days) || days < 1 || days > 3650) return { error: 'Masa berlaku harus angka 1-3650 hari.' };
    return { label: `Beri paket ${MEMBERSHIP_TIERS[tier].label} ${days} hari ke user ${target} (hari ditumpuk ke sisa aktif)`, action: { kind, target, tier, days } };
  }
  if (kind === 'kode') {
    const amount = parts[0];
    try { parsePlainAmountCheck(amount); } catch (error) { return { error: `Nominal kode ditolak: ${error.message}` }; }
    const value = Number(amount);
    const max = Number(env.ADDCODE_MAX_IDR || 1000000);
    if (value > max) return { error: `Nominal kode maksimal ${max.toLocaleString('id-ID')}.` };
    const code = (parts[1] || `GV${target.slice(-4)}${Math.random().toString(36).slice(2, 6).toUpperCase()}`).toUpperCase();
    if (!/^[A-Z0-9_-]{4,40}$/.test(code)) return { error: 'Kode harus 4-40 karakter (A-Z, 0-9, -, _).' };
    return { label: `Buat kode ${code} = Rp${value.toLocaleString('id-ID')} 1x pakai, KHUSUS user ${target}`, action: { kind, target, amount: value, code } };
  }
  if (kind === 'anime') {
    const category = (parts[0] || 'waifu').toLowerCase();
    if (!/^[a-z][a-z0-9-]{1,23}$/.test(category)) return { error: 'Kategori anime tidak valid (huruf kecil, contoh: waifu, neko, hug).' };
    return { label: `Kirim foto anime "${category}" ke user ${target} + beri akses 30 hari`, action: { kind, target, category } };
  }
  if (kind === 'info') return { label: `Cek data user ${target}`, action: { kind, target } };
  return { error: `Jenis give tidak dikenal. Pilihan: ${[...GIVE_KINDS].join(', ')}.` };
}

async function kodeAlias({ chatId, userId, arg, env }) {
  const parts = String(arg || '').trim().split(/\s+/).filter(Boolean);
  const head = (parts[0] || '').toLowerCase();
  if (!parts.length || head === 'help' || head === 'bantuan') {
    return [
      'KODE · alias /addcode (semua tersimpan di data/telegram-store.json)',
      '',
      '  /kode list                              → daftar kode + pemakaian',
      '  /kode tambah BONUS10K saldo 10000 5     → kode saldo Rp10.000, 5x pakai',
      '  /kode tambah HEMAT15 diskon 15 30 3     → diskon 15%, 30 hari, 3x pakai',
      '  /kode tambah PRO30 tier pro 30          → paket Pro (30 hari)',
      '  /kode hapus BONUS10K                    → hapus kode',
      '  /kode                                   → isi pertanyaan bertahap (sama seperti /addcode)',
      '',
      'Urutan token longgar: KODE dan jenis boleh ditukar. Nominal saldo harus angka bulat Rp1.000-Rp1.000.000 tanpa titik.',
    ].join('\n');
  }
  if (head === 'list') return addcodeCommand({ chatId, userId, arg: 'list', env });
  if (head === 'hapus' || head === 'delete') return addcodeCommand({ chatId, userId, arg: `hapus ${parts.slice(1).join(' ')}`, env });
  if (head === 'batal') return addcodeCommand({ chatId, userId, arg: 'batal', env });
  if (head === 'tambah' || head === 'add') {
    const rest = parts.slice(1);
    const known = new Set(['saldo', 'diskon', 'tier', 'paket']);
    // terima "<KODE> <jenis> ..." dan "<jenis> <KODE> ..."
    let kindToken = rest.find(token => known.has(token.toLowerCase()));
    let codeToken = rest.find(token => !known.has(token.toLowerCase()));
    if (!kindToken) return `/kode tambah butuh jenis: saldo | diskon | tier. Contoh: /kode tambah BONUS10K saldo 10000 5`;
    if (!codeToken) return '/kode tambah butuh kunci kode 4-40 karakter. Contoh: /kode tambah BONUS10K saldo 10000 5';
    const kind = kindToken.toLowerCase() === 'paket' ? 'tier' : kindToken.toLowerCase();
    const afterKind = rest.slice(rest.indexOf(kindToken) + 1).filter(token => token !== codeToken);
    const beforeKind = rest.slice(0, rest.indexOf(kindToken)).filter(token => token !== codeToken);
    const tail = [...beforeKind, ...afterKind];
    const mapped = kind === 'tier'
      ? `tier ${codeToken} ${tail[0] || ''} ${tail[1] || ''} ${tail[2] || ''}`
      : `${kind} ${codeToken} ${tail[0] || ''} ${tail[1] || ''} ${tail[2] || ''}`;
    return addcodeCommand({ chatId, userId, arg: mapped.trim(), env });
  }
  // "/kode BONUS10K saldo 10000" (tanpa kata "tambah")
  if (parts.some(token => ['saldo', 'diskon', 'tier', 'paket'].includes(token.toLowerCase()))) {
    const kindIndex = parts.findIndex(token => ['saldo', 'diskon', 'tier', 'paket'].includes(token.toLowerCase()));
    const kind = parts[kindIndex].toLowerCase() === 'paket' ? 'tier' : parts[kindIndex].toLowerCase();
    const code = parts.slice(0, kindIndex).join('') || parts[kindIndex + 1];
    const tail = parts.slice(kindIndex + 1).filter(token => token !== code);
    return addcodeCommand({ chatId, userId, arg: `${kind} ${code} ${tail.join(' ')}`.trim(), env });
  }
  return `Kode "${parts[0].slice(0, 24)}" tidak ditemukan. Pakai /kode list untuk melihat yang ada, /kode tambah <KODE> <saldo|diskon|tier> <nominal> [kali pakai], atau /kode untuk tanya-jawab.`;
}

async function runGiveAction(action, { chatId, userId, env, fetchImpl, sendMedia, replyTo, now = () => new Date() }) {
  // Jam bisa disuntik supaya tes tidak bergantung tanggal berjalan (bukan menyembunyikan bug).
  const at = isoAt(now);
  if (action.kind === 'info') {
    const [user, balance, membership, anime] = await Promise.all([
      getStoreUser(action.target, { env }), getStoreBalance(action.target, { env }),
      getMembership(action.target, { env, now: at }), getAnimeAccess(action.target, { env, now: at }),
    ]);
    if (!user) return `User ${action.target} belum pernah menghubungi bot, jadi tidak ada datanya.`;
    return [
      `DATA USER ${action.target} · ${String(user.name || user.firstName || 'tanpa nama').slice(0, 40)}`,
      `  Saldo: Rp${(Number(balance?.balanceIDR) || 0).toLocaleString('id-ID')} (dipakai order: Rp${(Number(balance?.heldIDR) || 0).toLocaleString('id-ID')})`,
      `  Paket: ${membership ? `${membership.label} (${membership.tier}) ${membership.active ? `aktif s/d ${membership.expiresAt.slice(0, 10)}` : `kedaluwarsa ${membership.expiresAt.slice(0, 10)}, grace s/d ${String(membership.graceUntil || '').slice(0, 10)}`}` : 'tidak ada'}`,
      `  Diskon efektif: ${effectiveDiscountPercent(user, at)}%`,
      `  Akses anime: ${anime?.allowed ? `ya, s/d ${String(anime.expiresAt).slice(0, 10)}` : 'tidak'}`,
      `  Poin loyalti: ${Number(user.loyaltyPoints) || 0}`,
    ].join('\n');
  }
  if (action.kind === 'saldo') {
    const result = await addStoreBalance(action.target, action.amount, userId, { env, now: at, reason: action.note || 'give-give owner' });
    return `✅ Saldo user ${result.userId} +Rp${result.added.toLocaleString('id-ID')} → sekarang Rp${result.balance.toLocaleString('id-ID')}. Tercatat di ledger + audit (ref ${result.ref}).`;
  }
  if (action.kind === 'tier') {
    const result = await grantMembership({ userId: action.target, tier: action.tier, days: action.days, actorId: userId, env, now: at, reason: 'give-give owner' });
    return `✅ Paket ${MEMBERSHIP_TIERS[action.tier].label} untuk user ${result.userId} berlaku s/d ${result.expiresAt.slice(0, 10)}${result.previousExpiresAt ? ` (ditumpuk dari ${result.previousExpiresAt.slice(0, 10)})` : ''}. Diskon ${result.discountPercent}% aktif saat checkout. Audit: grant_membership.`;
  }
  if (action.kind === 'kode') {
    const row = await addRedeemCode({ code: action.code, kind: 'saldo', amount: String(action.amount), maxUses: 1, forUserId: action.target, actorId: userId, note: `give khusus ${action.target}`, overwrite: true }, { env, now: at });
    return `✅ Kode ${row.code} siap (Rp${row.amountIDR.toLocaleString('id-ID')}, 1x pakai, hanya untuk user ${action.target}).\nTeruskan kodenya ke user; redeemed di bot toko. Batas: /addcode list`;
  }
  if (action.kind === 'anime') {
    const access = await setAnimeAccess({ userId: action.target, actorId: userId, days: Number(env.ANIME_GRANT_DAYS || 30), env, now: at, note: `give ${action.category}` });
    const image = await fetchCategoryAnime({ category: action.category, env, fetchImpl: fetchImpl || globalThis.fetch, importSharp: () => import('sharp') });
    if (!image?.ok) return `⚠️ Akses anime user ${action.target} sudah dicatat (s/d ${String(access.expiresAt).slice(0, 10)}), TETAPI foto gagal dikirim: ${image?.error || 'sumber tidak mengirim hasil'}.`;
    if (!sendMedia) return `⚠️ Akses anime user ${action.target} tercatat, tetapi jalur pengiriman media tidak tersedia.`;
    await sendFile(sendMedia, action.target, 'sendPhoto', image.buffer, `${action.category}.jpg`, image.mime || 'image/jpeg', `Dari owner · ${image.credit}`, replyTo);
    return `✅ Foto "${action.category}" dikirim ke user ${action.target} + akses anime s/d ${String(access.expiresAt).slice(0, 10)}.`;
  }
  return 'Jenis give tidak dikenal.';
}

async function giveCommand({ chatId, userId, arg, env, now }) {
  const parts = String(arg || '').trim().split(/\s+/);
  const kind = (parts[0] || '').toLowerCase();
  if (!kind || kind === 'help') return giveHelp();
  if (!GIVE_KINDS.has(kind)) return `Jenis give tidak dikenal: ${kind.slice(0, 20)}. Pilihan: ${[...GIVE_KINDS].join(', ')}.\n(gunakan /give untuk contoh lengkap)`;
  const target = String(parts[1] || '').trim();
  const preview = givePreview({ kind, target, rest: parts.slice(2).join(' '), env });
  if (preview.error) return `Give dibatalkan: ${preview.error}`;
  if (kind === 'info') {
    // Baca-saja: tidak mengubah apa pun, jadi tidak perlu konfirmasi "ya".
    try { return await runGiveAction(preview.action, { chatId, userId, env, now }); }
    catch (error) { return `Give gagal: ${String(error?.message || error).slice(0, 200)}`; }
  }
  flowSet(chatId, { kind: 'give', step: 'confirm', action: preview.action });
  return `KONFIRMASI GIVE\n  ${preview.label}\n\nBalas "ya" untuk jalankan, atau apa pun untuk batal (kedaluwarsa 10 menit).\nSemua aksi give dicatat ke ledger + auditLog.`;
}

async function runPendingGive({ chatId, userId, env, text, fetchImpl, sendMedia, sendMessage, replyTo, now = () => new Date() }) {
  const flow = flowGet(chatId);
  if (!flow || flow.kind !== 'give') return null;
  flowClear(chatId);
  if (!/^(ya|y|ok|setuju|gas)$/i.test(String(text || '').trim())) return 'Give dibatalkan, tidak ada yang berubah.';
  try {
    return await withResourceJob(() => runGiveAction(flow.action, { chatId, userId, env, fetchImpl, sendMedia, replyTo, now }), 'give', { owner: true, env, ...mediaQueueOptionsFor(sendMessage, chatId, 'give') });
  } catch (error) {
    return `Give gagal: ${String(error?.message || error).slice(0, 200)}`;
  }
}

async function getExternalModules() {
  const [search, naze, local, images, contactSheet] = await Promise.all([
    import('../bot/src/public-search.js'), import('../bot/src/naze-api.js'), import('../bot/src/local-downloader.js'), import('../bot/src/free-image.js'), import('../bot/src/youtube-contact-sheet.js'),
  ]);
  return { ...search, ...naze, ...local, ...images, ...contactSheet };
}
async function externalText(url, fetchImpl) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}
async function weather(code, fetchImpl) {
  const value = String(code || '').trim();
  if (!/^\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(value)) throw new Error('Gunakan kode adm4 BMKG, contoh: 31.71.03.1001.');
  const response = await externalText(`https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4=${encodeURIComponent(value)}`, fetchImpl);
  const data = await response.json();
  const rows = (data?.data || []).flatMap(x => x?.cuaca || []).flat().slice(0, 6);
  if (!rows.length) throw new Error('BMKG tidak menemukan prakiraan untuk kode itu.');
  const location = data?.lokasi || {};
  return [`Cuaca BMKG: ${location.desa || location.kecamatan || value}`, ...rows.map(x => `${x.local_datetime || x.datetime || ''}: ${x.weather_desc || x.weather || '—'}, ${x.t || '—'}°C, kelembapan ${x.hu || '—'}%`) ].join('\n');
}
async function dispatch(command, { message, chatId, userId, env, sendMessage, sendMedia, fetchImpl, now, persistMemory = false, mediaServices }) {
  const { name, arg } = command;
  const quoted = message.reply_to_message || message;
  const replyTo = message.message_id;
  const respond = (text) => String(text).slice(0, MAX_REPLY);
  const mediaQueueOptions = (label) => ({ onQueued: ({ position, reason, minFreeDiskBytes }) => sendMessage(chatId, `Permintaan ${label} masuk antrean #${position}. Bot akan lanjut otomatis setelah job sebelumnya selesai.${reason === 'disk' ? ` Menunggu ruang kosong minimal ${Math.round(minFreeDiskBytes / 1024 / 1024)} MB.` : ''}`, { replyTo }) });
  if (name === 'start') return respond(`Agen Telegram siap.\n${menuText()}`);
  if (name === 'riset-terakhir' || name === 'researchlast') { const record = await getTelegramResearch(chatId); return record ? respond(`RISET TERAKHIR · ${record.query}\nMulai: ${formatResearchTime(new Date(record.startedAt))} WIB\nSelesai: ${formatResearchTime(new Date(record.completedAt))} WIB\nTotal nyata: ${formatElapsed(record.elapsedMs)}\n\n${record.details}`) : respond('Belum ada arsip riset tersimpan di chat ini.'); }
  if (name === 'lupamemori' || name === 'forgetmemory') { await clearTelegramMemory(chatId); history.delete(String(chatId)); return respond('Backup ringkasan teks dan arsip riset chat pribadi ini sudah dihapus dari data lokal bot.'); }
  if (['o','aw','owner','menu_owner','menuowner'].includes(name)) { const {listAIKeySlots}=await import('../bot/src/private-keys.js'); return respond(`PANEL OWNER · ${env.BOT_NAME||'Toko Digital Lina'}\nBackend AI: ${env.DEFAULT_AI_PROVIDER||'auto'}\n${listAIKeySlots(env).map(p=>`${p.label}: ${p.slots.filter(x=>x.configured).length}/3 slot aktif`).join('\n')}\n\nKey tidak pernah ditampilkan atau diterima lewat chat. Ubah langsung di linadigital.env/panel. Perintah: /keys, /usekey-v1-1, /useprovider-v1, /useprovider-auto (v1 Gemini, v2 Groq, v3 OpenRouter).`); }
  if (name === 'list' && arg.toLowerCase()==='key' || name==='keys') { const {listAIKeySlots}=await import('../bot/src/private-keys.js'); return respond(listAIKeySlots(env).map(p=>`${p.code} ${p.label}:\n${p.slots.map(x=>`  ${x.slotId}${x.active?'*':''} (${x.env}): ${x.configured?'terpasang':'kosong'}`).join('\n')}`).join('\n')+'\nAuto mode bergantian hanya setelah jawaban berhasil. 429 berhenti tanpa pindah key/provider. Key tidak ditampilkan; isi hanya di linadigital.env/panel privat.'); }
  if (/^addkey-(?:v[1-3]|[1-3])-\d+$/.test(name)) { const [,provider,slot]=name.match(/^addkey-(v[1-3]|[1-3])-(\d+)$/); const {aiKeySpec,listAIKeySlots}=await import('../bot/src/private-keys.js'); const spec=aiKeySpec(provider,slot); if(!spec) return respond('Slot tidak valid. Gunakan v1/v2/v3 dengan slot 1–3.'); if(arg.trim()) return respond('Secret tidak boleh dikirim lewat Telegram. Jangan kirim key di chat; isi langsung di Environment panel/linadigital.env privat. Jika key asli sudah terkirim, rotasi dari dashboard provider.'); const row=listAIKeySlots(env).find(x=>x.code===spec.code)?.slots.find(x=>x.slot===spec.slot); return respond(`${spec.slotId} adalah ${spec.label} · ${spec.env} · ${row?.configured?'sudah terpasang':'masih kosong'}. Isi nilainya hanya di Environment panel/linadigital.env privat, lalu restart server.`); }
  if (/^usekey-(?:v[1-3]|[1-3])-\d+$/.test(name)) { const [,provider,slot]=name.match(/^usekey-(v[1-3]|[1-3])-(\d+)$/); try { const {setActiveAIKey}=await import('../bot/src/private-keys.js'); const result=await setActiveAIKey(provider,slot); return respond(`Slot ${result.slot} provider ${result.provider} dipilih.`); } catch(error) { return respond(error.message); } }
  if (/^useprovider-(?:auto|v[1-3]|[1-3])$/.test(name)) { const provider=name.slice('useprovider-'.length); try { const {setDefaultAIProvider}=await import('../bot/src/private-keys.js'); const result=await setDefaultAIProvider(provider); return respond(`Provider default: ${result.label}.`); } catch(error) { return respond(error.message); } }
  if (/^(?:addkey-|newkey-)/.test(name)) return respond('Key tidak boleh dikirim melalui chat. Isi key langsung di linadigital.env atau Environment panel server; tidak pernah ditampilkan kembali.');
  if (name === 'menu' || name === 'help') return respond(menuText());
  if (name === 'capabilities') return respond('KEMAMPUAN AGENT OWNER\nAI chat: /ai. Backend AI: v1 Gemini, v2 Groq, v3 OpenRouter (bukan batas kemampuan). Pencarian: /search, /ytmch (kolase thumbnail + tautan YouTube), /ytmusicsearch. Media: /play, /mp3, /tt, /lirik, /brat, /bratpjg, /hd, /hdv, /sa, /genefoto (bergantung tool, sumber, dan konfigurasi server). Utilitas: /ping, /infocuaca, /artikan, /kamus, /math, game lokal. Riwayat & bersih-bersih: /riwayat, /hapus <nomor>, /hapussemua ya, /beresi (menghapus permanen file hasil unduhan milikmu saja, tidak menyentuh source/config/data sesi), /cekdisk (lihat yang makan ruang), /bersihin lalu /bersihin ya (hapus file yatim + kadaluarsa dari downloader; whitelist hanya folder unduhan/cache media, data/ dan secret tidak pernah disentuh). Voucher: /addcode (buat/list/hapus kode saldo-diskon-tier, tersimpan di data/telegram-store.json tanpa restart). Give: /give saldo|kode|tier|anime|info <userId> (owner-only, konfirmasi "ya", tercatat ledger+audit). Anime owner-only: /anime [kategori] (nekos.best, kredit artist), /reqanime <nama> (Jikan), /animes. Batas unduh jalur Telegram: MP3 80 MB (durasi bebas) dengan bitrate disesuaikan agar muat dikirim, MP4 mengikuti batas standar Bot API 50 MB (target aman 47 MB, kualitas diturunkan otomatis); kalau benar-benar tidak muat, hasil dibatalkan/diarsipkan di server dan bisa kamu hapus sendiri. Kualitas bisa diminta: /play <tautan> 1080p|720p|480p|360p|240p|144p (default 1080p; angka seperti 260p tidak ada, otomatis dipetakan ke 240p); kalau tidak muat dikirim, bot turun sendiri sampai 144p. Durasi + resolusi + ukuran selalu tampil di caption file dan di /riwayat. Lirik: MP4+MP3+lirik .lrc untuk /play dan /tt (LRCLIB, basis data lirik terbuka); /lirik berdiri sendiri, dan lirik yang kamu tempel dibuatkan timestamp ESTIMASI (bukan timestamp resmi, dilabeli di dalam file). Diagnostik: /cekdownloader (versi yt-dlp/ffmpeg/ffprobe, curl_cffi, cookies, NaZe on/off, batas, disk, host yang sedang jeda proteksi) dan /antrean (job aktif + mengantre). Cookies opsional untuk video milikmu/berizin: YT_DLP_COOKIES_FILE=data/cookies.txt (chmod 600); tanpa NaZe cukup biarkan NAZE_API_KEY kosong atau DOWNLOAD_ONLINE=off — semua jalan lewat yt-dlp lokal. Kalau sumber memblokir IP server (HTTP 403), bot berhenti menembak ulang dan memberi tahu perkiraan jedanya; ini bukan bug antrean tapi pembatasan dari sisi sumber. Jalur WhatsApp lebih longgar: MP4 sampai 180 MB dan MP3 80 MB. Owner: pengelolaan key/provider, status, akses media WA, kebijakan AI pelanggan, serta tinjau stok/order/deposit/transfer toko. Code-agent: baca source aman dan usulkan patch satu file; penerapan perlu perintah konfirmasi, backup, tes, rollback jika gagal. Batas: hanya DM owner; tidak ada shell bebas, deploy/push/restart otomatis, atau akses panel provider; aktivasi order bukan pemasangan otomatis. Jangan kirim secret lewat chat.');
  if (name === 'ping') return respond(`ONLINE · Node ${process.version} · uptime ${Math.floor(process.uptime()/60)} menit · RSS ${Math.round(process.memoryUsage().rss/1024/1024)} MB`);
  if (name === 'waktu' || name === 'time') return respond(new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeStyle: 'medium', timeZone: 'Asia/Jakarta' }).format(now()));
  if (name === 'ai' || name === 'ask') {
    if (!arg) return respond('Format: /ai <pertanyaan>.');
    const key = String(chatId), rows = history.get(key) || [];
    const answer = await askAI(selectedAIProvider(), arg, rows);
    await remember(key, 'user', arg, persistMemory); await remember(key, 'assistant', answer, persistMemory);
    return respond(answer);
  }
  if (name === 'aim' || name === 'aic') return respond('Untuk AI chat owner gunakan /ai <pertanyaan>. v1 Gemini, v2 Groq, dan v3 OpenRouter itu pilihan backend AI, bukan batas kemampuan agent. Fitur nyata dan batasnya: /capabilities atau /menu.');
  if (name === 'search' || name === 'ytmch' || name === 'ytmusicsearch') {
    if (!arg) return respond(`Format: /${name} <kata kunci>.`);
    const startedMs = Date.now(), startedAt = new Date(startedMs).toISOString();
    try {
      const mod = await getExternalModules();
      const rows = name === 'search' ? await mod.googleSearch(arg, 8) : await mod.youtubeSearch(arg, name === 'ytmusicsearch' ? 20 : 19);
      if (!rows.length) throw new Error('Hasil pencarian kosong.');
      const details = rows.map((row, i) => `${String(i+1).padStart(2,'0')}. ${String(row.title||'Tanpa judul').slice(0,150)}${row.channel ? ` · ${String(row.channel).slice(0,80)}` : ''}\n${row.url || `https://youtube.com/watch?v=${row.id}`}`).join('\n\n');
      const completedMs = Date.now(), completedAt = new Date(completedMs).toISOString(), elapsedMs = completedMs - startedMs;
      let archive = '';
      if (persistMemory) { try { await saveTelegramResearch(chatId, { query: arg, startedAt, completedAt, elapsedMs, details }); archive = '\nCatatan teks dan sumber tersimpan lokal.'; } catch { archive = '\nArsip lokal gagal disimpan.'; } }
      if (name === 'ytmch') {
        let preview = '';
        if (sendMedia) { try { const makeSheet = mediaServices?.createYouTubeContactSheet || mod.createYouTubeContactSheet; const buffer = await makeSheet(rows, { fetchImpl }); await sendMedia(chatId, { method:'sendPhoto', buffer, filename:'youtube-preview.jpg', mime:'image/jpeg', caption:`YouTube · ${rows.length} hasil · pratinjau thumbnail`, replyTo }); } catch { preview = 'Pratinjau gambar tidak tersedia; tautan hasil tetap dikirim.\n\n'; } }
        return respond(`${preview}YouTube · ${rows.length} hasil (thumbnail + tautan)${archive}\n\n${details}`);
      }
      return respond(`RISET · ${arg}\nMulai: ${formatResearchTime(new Date(startedAt))} WIB\nSelesai: ${formatResearchTime(new Date(completedAt))} WIB\nTotal nyata: ${formatElapsed(elapsedMs)}\nSumber: ${rows.length}${archive}\n\n${details}`);
    } catch (error) {
      const completedMs = Date.now(), completedAt = new Date(completedMs).toISOString(), elapsedMs = completedMs - startedMs;
      if (persistMemory) { try { await saveTelegramResearch(chatId, { query: arg, startedAt, completedAt, elapsedMs, details: `Riset gagal: ${error.message || 'pencarian gagal'}` }); } catch {} }
      return respond(`RISET GAGAL · ${arg}\nMulai: ${formatResearchTime(new Date(startedAt))} WIB\nSelesai: ${formatResearchTime(new Date(completedAt))} WIB\nTotal nyata: ${formatElapsed(elapsedMs)}\n${error.message || 'Pencarian gagal.'} Coba lagi nanti.`);
    }
  }
  if (name === 'riwayat' || name === 'history') {
    try { return respond(await historyReply(chatId, env)); } catch (error) { return respond(`Riwayat tidak dapat dibaca: ${error?.message || 'gagal'}`); }
  }
  if (name === 'hapus') {
    const numbers = String(arg || '').match(/\d+/g)?.map(Number).filter(n => n > 0) || [];
    if (!numbers.length) return respond('Format: .hapus <nomor>\nAmbil nomornya dari .riwayat (contoh: .hapus 2). Untuk semua: .hapussemua ya');
    try { return respond(await deleteReply(chatId, numbers, env)); } catch (error) { return respond(`Penghapusan gagal: ${error?.message || 'gagal'}`); }
  }
  if (name === 'hapussemua') {
    try { return respond(await deleteAllReply(chatId, String(arg || '').trim().toLowerCase(), env)); } catch (error) { return respond(`Penghapusan gagal: ${error?.message || 'gagal'}`); }
  }
  if (name === 'beresi') {
    try { return respond(await sweepReply(env)); } catch (error) { return respond(`Beres-beres gagal: ${error?.message || 'gagal'}`); }
  }
  // Bersih-bersih file downloader (whitelist folder; data/ & secret tidak pernah disentuh).
  if (name === 'bersihin' || name === 'hapusmedia' || name === 'bersihdownload') {
    const apply = /^(ya|y|hapus|eksekusi)$/i.test(String(arg || '').trim());
    try {
      const snapshot = await diskSnapshot(process.cwd());
      const plan = await planDownloadCleanup({ env, apply, freeBytes: snapshot?.freeBytes });
      if (!apply && !plan.planned?.length) {
        return respond(`${formatDiskSnapshot(snapshot)}\n${formatCleanupPlan(plan)}`);
      }
      return respond(`${formatDiskSnapshot(snapshot)}\n${formatCleanupPlan(plan, { apply })}`);
    } catch (error) { return respond(`Bersih-bersih gagal: ${String(error?.message || error).slice(0, 200)}`); }
  }
  if (name === 'cekdisk' || name === 'disk' || name === 'ruang') {
    try {
      const snapshot = await diskSnapshot(process.cwd());
      const plan = await planDownloadCleanup({ env, apply: false, freeBytes: snapshot?.freeBytes });
      return respond(formatDiskReport(plan, snapshot));
    } catch (error) { return respond(`Cek disk gagal: ${String(error?.message || error).slice(0, 200)}`); }
  }
  if (name === 'addcode') {
    try { return respond(await addcodeCommand({ chatId, userId, arg, env })); }
    catch (error) { return respond(`Addcode gagal: ${String(error?.message || error).slice(0, 220)}`); }
  }
  if (name === 'kode' || name === 'voucher') {
    try { return respond(await kodeAlias({ chatId, userId, arg, env })); }
    catch (error) { return respond(`Kode gagal: ${String(error?.message || error).slice(0, 220)}`); }
  }
  if (name === 'give' || name === 'grant') {
    try { return respond(await giveCommand({ chatId, userId, arg, env, now })); }
    catch (error) { return respond(`Give gagal: ${String(error?.message || error).slice(0, 220)}`); }
  }
  if (name === 'batal' || name === 'cancel') {
    if (!flowGet(chatId)) return respond('Tidak ada alur owner yang sedang berjalan.');
    flowClear(chatId);
    return respond('Alur owner dibatalkan. Tidak ada data yang diubah.');
  }
  // Diagnostik downloader + antrean (versi Telegram, setara .cekmedia/.antrean WhatsApp).
  if (name === 'cekdownloader' || name === 'mediacek' || name === 'cekmedia' || name === 'diagmedia' || name === 'unduhcek') {
    try {
      const report = await mediaReadiness({ env, channel: 'telegram', throttle: hostThrottle({ env }) });
      const snapshot = await diskSnapshot(process.cwd());
      const policy = cleanupPolicy(env);
      const tips = [
        '',
        formatDiskSnapshot(snapshot),
        `🧹 Simpan ${Math.round(policy.retentionMs / 3600000)} jam · yatim >${Math.round(policy.tempMs / 60000)} menit disapu · hapus setelah kirim: ${policy.deleteAfterSend ? 'ON' : 'off'} · perintah: /cekdisk, /bersihin (dry-run) lalu /bersihin ya`,
        '🧪 Tes manual di server (paling jujur, bypass bot):',
        '  yt-dlp --impersonate chrome-131 --no-playlist -f "bv*[height<=720]+ba/b" --merge-output-format mp4 -o "/tmp/uji.%(ext)s" "TAUTAN"',
        '  (kalau di terminal jalan tapi lewat bot gagal, berarti bot belum pakai cookies/impersonate)',
        '🍪 403 terus? Export cookies.txt dari video MILIKMU/berizin (ekstensi "Get cookies.txt LOCALLY"), simpan sebagai data/cookies.txt, isi YT_DLP_COOKIES_FILE=data/cookies.txt, chmod 600, restart bot.',
        '🚫 Tanpa NaZe: biarkan NAZE_API_KEY kosong atau DOWNLOAD_ONLINE=off → semua lewat yt-dlp lokal + cookies.',
        '🎬 Kualitas: /play <tautan> 720p (hemat) atau 1080p; durasi + resolusi tampil di caption file.',
        '⏳ Durasi panjang: cek dulu dengan /cekdownloader; bot menolak di awal kalau MP4-nya pasti tidak muat dikirim (pakai /mp3 untuk durasi bebas).',
      ].join('\n');
      return respond(`${formatMediaReadiness(report)}\n${tips}`.slice(0, MAX_REPLY));
    } catch (error) {
      return respond(`Diagnostik downloader gagal: ${String(error?.message || error).slice(0, 200)}`);
    }
  }
  if (name === 'antrean' || name === 'antrian' || name === 'queue') {
    try {
      const report = await queueStatusReport({ env, channel: 'telegram' });
      const cooldowns = hostThrottle({ env }).active();
      const cool = cooldowns.length ? `\n🚦 Jeda proteksi: ${cooldowns.map(row => `${row.host} ±${Math.ceil(row.remainingMs / 60000)} menit (${row.kind})`).join(', ')}` : '';
      return respond(`${report}${cool}`.slice(0, MAX_REPLY));
    } catch (error) {
      return respond(`Laporan antrean gagal: ${String(error?.message || error).slice(0, 200)}`);
    }
  }
  // Lirik berdiri sendiri: judul-artis, tautan, atau lirik yang ditempel user (sinkronisasi estimasi).
  if (name === 'lirik' || name === 'lrc' || name === 'lyric' || name === 'lyrics') {
    const remembered = lastMediaMeta.get(String(chatId)) || {};
    const netFetch = fetchImpl || globalThis.fetch;
    if (!arg) {
      return respond([
        'Format /lirik:',
        '• /lirik <judul> - <artis>          (cari di LRCLIB, basis data lirik terbuka)',
        '• /lirik <tautan YouTube/TikTok>    (judul diambil dari sumbernya)',
        '• /lirik lalu tempel lirik lengkap   (dibuatkan .lrc, timestamp ESTIMASI dari durasi)',
        remembered.title ? `\nUnduhan terakhir di chat ini: "${String(remembered.title).slice(0, 80)}"${remembered.durationSeconds ? ` · ${formatDuration(remembered.durationSeconds)}` : ''} — tinggal kirim /lirik untuk pakai itu.` : '',
        'Catatan: lirik dipakai wajar untuk konten milikmu/berizin; bot tidak scraping massal situs lirik.',
      ].filter(Boolean).join('\n'));
    }
    const lines = String(arg).split('\n').filter(line => line.trim()).length;
    const isUrl = /^(https?:\/\/)?(www\.)?(youtube\.com|youtu\.be|tiktok\.com|vm\.tiktok|vt\.tiktok|twitter\.com|x\.com)\//i.test(arg.trim());
    try {
      let payload;
      if (isUrl) {
        let checked;
        try { checked = validSource(arg.trim()); } catch (error) { return respond(error?.message || 'Tautan sumber tidak didukung.'); }
        const music = await import('../bot/src/music.js');
        const meta = await music.getSourceMetadata(checked, { fetchImpl: netFetch }) || {};
        payload = await resolveLyrics({
          title: meta.title || remembered.title || '', artist: meta.artist || '',
          durationSeconds: remembered.durationSeconds || null, fetchImpl: netFetch, env,
        });
      } else if (lines >= 4 || hasTimestamps(arg)) {
        const manual = parseManualLyrics(arg);
        payload = await resolveLyrics({
          title: manual.title || remembered.title || '', artist: manual.artist || remembered.artist || '',
          durationSeconds: manual.durationSeconds || remembered.durationSeconds || null,
          plainText: arg, fetchImpl: netFetch, env,
        });
      } else {
        const parsed = splitTitleArtist(arg);
        payload = await resolveLyrics({ title: parsed.title, artist: parsed.artist, durationSeconds: remembered.durationSeconds || null, fetchImpl: netFetch, env });
        if (!payload?.lrc && parsed.artist) {
          // Kadang orang menulis "Judul - Artis", kebalikan dari konvensi. Coba tukar sekali.
          const swapped = await resolveLyrics({ title: parsed.artist, artist: parsed.title, durationSeconds: remembered.durationSeconds || null, fetchImpl: netFetch, env });
          if (swapped?.lrc) payload = swapped;
        }
      }
      if (!payload?.lrc) {
        return respond(`Lirik tidak ditemukan: ${payload?.reason || 'tidak ada hasil dari LRCLIB'}.\nCoba: /lirik <judul> - <artis>, atau tempel lirikmu (4 baris atau lebih) lalu bot buatkan file .lrc dengan timestamp estimasi.`);
      }
      const filename = lrcFilename(payload.title || remembered.title || 'lirik');
      const caption = [
        `Lirik · ${payload.artist ? `${String(payload.artist).slice(0, 80)} - ` : ''}${String(payload.title || '').slice(0, 80)}`.trim(),
        payload.kind === 'estimated' ? '⏱️ Timestamp ESTIMASI (bagi rata dari durasi), bukan timestamp resmi.' : '⏱️ Timestamp sinkron dari LRCLIB.',
        'Sumber terbuka: LRCLIB · pakai wajar untuk konten milikmu/berizin.',
      ].join('\n');
      await sendFile(sendMedia, chatId, 'sendDocument', Buffer.from(payload.lrc, 'utf8'), filename, 'text/plain', caption, replyTo);
      return respond(`Lirik terkirim: ${filename} (${payload.kind === 'estimated' ? 'sinkronisasi estimasi' : 'sinkron resmi'}, ${Buffer.byteLength(payload.lrc, 'utf8')} byte).`);
    } catch (error) {
      return respond(`Lirik gagal: ${downloadErrorReason(error).slice(0, 240)}`);
    }
  }
  if (name === 'animes') {
    const rows = await listAnimeCategories({ env, fetchImpl: fetchImpl || globalThis.fetch });
    return respond(`Kategori anime (nekos.best, ${rows.length} buah):\n${rows.join(', ')}`);
  }
  if (name === 'anime' || name === 'fotoanime' || name === 'nekos' || name === 'reqanime') {
    if (String(env.OWNER_ANIME || '1').trim().toLowerCase() === '0') return respond('Fitur anime sedang dimatikan lewat env OWNER_ANIME=0.');
    if (String(userId || chatId) !== String(env.OWNER_CHAT_ID || '')) return respond('Fitur anime hanya untuk owner bot ini.');
    try {
      const answer = await animeRequest({ chatId, env, fetchImpl, sendMedia, sendMessage, replyTo, name, arg });
      return respond(answer);
    } catch (error) {
      if (error?.animeFailed) return respond(`❌ ${String(error.message).slice(0, 240)}`);
      return respond(`Foto anime gagal: ${String(error?.message || error).slice(0, 200)}`);
    }
  }
  if (name === 'play' || name === 'mp3' || name === 'tt') {
    if (!arg) return respond(`Format: /${name} <tautan YouTube/TikTok/X>${name === 'tt' ? ' (TikTok/Shorts: kirim MP4 + MP3 + lirik)' : ''}.\nButuh kualitas tertentu? Tulis di belakang tautan: /${name} <tautan> 1080p 720p 480p 360p 240p 144p (default 1080p, otomatis turun sampai 144p kalau tidak muat dikirim bot; "260p" tidak ada, yang ada 240p).`);
    const quality = parseQualityHint(arg);
    try { validSource(quality.source); } catch (error) { return respond(error?.message || 'Tautan sumber tidak didukung.'); }
    const isOwnerRequest = String(userId || chatId) === String(env.OWNER_CHAT_ID || '');
    // /tt = TikTok/Shorts: kirim MP4 + MP3 juga (sebelumnya video selalu dilewati -> selalu "gagal").
    const wantVideo = name === 'play' || name === 'tt';
    // Lirik ikut default: MP4 + MP3 + .lrc (kalau ketemu), sesuai permintaan "3 file sekali jalan".
    const wantLyrics = name !== 'mp3' || flagOn(env.LYRICS_ON_MP3);
    const queueMeta = downloadQueueOptions({ label: name, owner: isOwnerRequest, notify: text => sendMessage(chatId, text, { replyTo }) });
    // Jalur Telegram: ikut batas standar Bot API (video <=50 MB, auto-optimize <=47 MB).
    const limits = channelLimits('telegram');
    try {
      return await withResourceJob(async () => {
        await sendMessage(chatId, `──────── DOWNLOADER · TOKO DIGITAL LINA ────────\nStatus: permintaan diterima; sedang memeriksa sumber dan menyiapkan unduhan. Urutan kirim: ${wantVideo ? 'MP4 → ' : ''}MP3${wantLyrics ? ' → lirik (.lrc)' : ''}. Tanpa klaim palsu dan tanpa progress bohong.${quality.hint ? `\nKualitas diminta: ${quality.hint}${quality.snappedFrom ? ` (tinggi ${quality.snappedFrom}p tidak ada, dipakai ${quality.requestedHeight}p)` : ''} — otomatis turun ke 240p/144p kalau tidak muat dikirim.` : ''}`, { replyTo });
        const mod = mediaServices || await getExternalModules();
        const music = await import('../bot/src/music.js');
        const services = { ...mod, getTimedLyrics: (url, opts) => music.getTimedLyrics(url, { ...opts, fetchImpl: opts?.fetchImpl || fetchImpl }), fetchImpl,
          // Hemat disk: salinan server dihapus setelah terkirim + sapuan yatim/kadaluarsa setelah job.
          afterSendCleanup: file => deleteAfterSend(file, { env }),
          sweepAfterJob: () => sweepAfterJob({ env }) };
        const summary = await runDownloadFlow({
          source: quality.source,
          video: wantVideo,
          audio: true,
          lyrics: wantLyrics,
          channel: 'telegram',
          services,
          limits,
          env,
          owner: isOwnerRequest,
          requestedHeight: quality.requestedHeight,
          notify: text => sendMessage(chatId, text, { replyTo }),
          notifyOwner: isOwnerRequest ? null : (text => sendMessage(String(env.OWNER_CHAT_ID), text).catch(() => {})),
          sendVideo: file => sendFile(sendMedia, chatId, 'sendVideo', file.buffer, 'video.mp4', file.mime || 'video/mp4', mediaCaption(file, 'Video'), replyTo),
          sendAudio: file => sendFile(sendMedia, chatId, 'sendAudio', file.buffer, 'audio.mp3', file.mime || 'audio/mpeg', mediaCaption(file, 'Audio'), replyTo),
          sendLyrics: timed => sendFile(sendMedia, chatId, 'sendDocument', Buffer.from(timed.lrc, 'utf8'), lrcFilename(timed.title || 'lirik'), 'text/plain',
            `Lirik ${timed.estimated ? '(sinkronisasi ESTIMASI, bukan timestamp resmi)' : 'bertimestamp'} (.lrc).${timed.artist ? `\n${String(timed.artist).slice(0, 80)} - ${String(timed.title || '').slice(0, 80)}` : ''}\nSumber terbuka: LRCLIB · pakai wajar untuk konten milikmu.`, replyTo),
        });
        rememberMediaMeta(chatId, summary);
        await rememberDownloads(chatId, quality.source, summary, env);
        const ok = [summary.video?.ok && 'MP4', summary.audio?.ok && 'MP3', summary.lyrics?.ok && 'lirik'].filter(Boolean);
        const reasons = failureReasons(summary, { wantVideo });
        const details = [summary.video?.ok ? summary.video.meta : null, summary.audio?.ok ? summary.audio.meta : null].filter(Boolean);
        const freedNote = summary.freedBytes ? `\n🧹 Ruang dibebaskan ${mbOf(summary.freedBytes)} MB (salinan server dihapus setelah terkirim). Cek: /cekdisk · sapu yatim: /bersihin` : '';
        if (ok.length) return `Selesai, media terkirim: ${ok.join(', ')}.${details.length ? `
${details.join('\n')}` : ''}${reasons.length ? `
Masih gagal: ${reasons.join(' | ')}` : ''}${freedNote}`;
        return `Tidak ada file yang berhasil dikirim (tanpa klaim palsu).
${reasons.join('\n')}`;
      }, 'telegram-download', { ...queueMeta, onQueued: queueMeta.onQueued });
    } catch (error) { return respond(downloadErrorReason(error) === 'gagal' ? 'Unduhan gagal.' : `Unduhan gagal: ${downloadErrorReason(error)}`); }
  }
  if (name === 'artikan' || name === 'translate') {
    if (!arg) return respond('Format: /artikan <teks>.');
    try { const url = new URL('https://translate.googleapis.com/translate_a/single'); url.search = new URLSearchParams({ client:'gtx', sl:'auto', tl:'id', dt:'t', q:arg }).toString(); const response = await externalText(url, fetchImpl); const data = await response.json(); return respond((data[0]||[]).map(x=>x?.[0]||'').join('') || 'Terjemahan kosong.'); }
    catch { return respond('Terjemahan tidak tersedia saat ini.'); }
  }
  if (name === 'kamus') {
    if (!arg) return respond('Format: /kamus <kata>.');
    try { const response = await externalText(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(arg)}`, fetchImpl); const data = await response.json(); const lines = (data[0]?.meanings||[]).slice(0,3).map(x=>`${x.partOfSpeech}: ${x.definitions?.[0]?.definition||''}`); return respond(lines.join('\n') || 'Arti tidak tersedia.'); }
    catch { return respond('Arti tidak ditemukan; kamus ini terutama mendukung bahasa Inggris.'); }
  }
  if (name === 'infocuaca' || name === 'cuaca') { try { return respond(await weather(arg, fetchImpl)); } catch (error) { return respond(error.message || 'Prakiraan gagal.'); } }
  if (name === 'math') { try { return respond(`Hasil: ${mathResult(arg)}`); } catch { return respond('Ekspresi tidak valid. Contoh: /math (12+3)*4.'); } }
  if (name === 'dadu') return respond(`Dadu: ${1 + Math.floor(Math.random()*6)}`);
  if (name === 'koin') return respond(Math.random() < .5 ? 'Angka' : 'Gambar');
  if (name === 'suit') { const user = arg.toLowerCase(), bot = ['batu','gunting','kertas'][Math.floor(Math.random()*3)]; if (!['batu','gunting','kertas'].includes(user)) return respond('Format: /suit batu|gunting|kertas.'); const a=['batu','gunting','kertas'].indexOf(user), b=['batu','gunting','kertas'].indexOf(bot); return respond(`${user} vs ${bot}: ${a===b?'seri':(a-b+3)%3===1?'menang':'kalah'}.`); }
  if (name==='wordle') { const target='KUNCI',guess=arg.trim().toUpperCase(); if(!/^[A-Z]{5}$/.test(guess)) return respond('Format: /wordle <5 huruf>. Kata hari ini: kata Indonesia 5 huruf.'); return respond([...guess].map((c,i)=>c===target[i]?'🟩':target.includes(c)?'🟨':'⬛').join('')+(guess===target?' Benar!':' Coba lagi.')); }
  if (name==='truthordare') return respond('Jujur: hal baru apa yang ingin kamu pelajari?');
  if (name==='wouldyourrather') return respond('Pilih: bisa memahami semua bahasa atau bisa memainkan semua alat musik?');
  if (name==='reaction') return respond('Pilih reaksi: jempol, tertawa, atau tepuk tangan.');
  const gameMap = { tebakkata:'tebakkata',asahotak:'asahotak',caklontong:'caklontong',siapakahaku:'siapakahaku',tebakibukota:'tebakibukota',tebakbendera:'tebakbendera',susunkata:'susunkata',tebakbom:'tebakbom',nyerah:'nyerah',tictactoe:'tictactoe',ulartangga:'ulartangga' };
  if (gameMap[name]) {
    const games = await import('../bot/src/local-games.js');
    const jid = String(chatId);
    const result = name === 'tebakbom' ? games.bombGame(jid,arg) : name === 'nyerah' ? games.giveUpQuiz(jid) : name === 'tictactoe' ? games.ticTacToe(jid,String(userId),arg) : name === 'ulartangga' ? games.snakesLadders(jid) : arg ? games.answerQuiz(gameMap[name],jid,arg) : games.startQuiz(gameMap[name],jid);
    return respond(result);
  }
  if (name === 'genefoto') {
    if (!arg) return respond('Format: /genefoto <deskripsi gambar>.');
    try { return await withResourceJob(async()=>{const { generateHordeImage } = await import('../bot/src/free-image.js'); const image = await generateHordeImage(arg); await sendFile(sendMedia,chatId,'sendPhoto',image.buffer,'generated.png',image.mime,'Gambar hasil AI Horde.',replyTo); return respond('Gambar berhasil dikirim.');},'telegram-genefoto',mediaQueueOptions('/genefoto')); }
    catch (error) { return respond(error.message || 'Gambar gagal dibuat; coba lagi nanti.'); }
  }
  if (name === 'brat' || name === 'bratpjg') {
    if (!arg) return respond(`Format: /${name} <teks>.`);
    try { return await withResourceJob(async()=>{const media = await import('../bot/src/media-tools.js'); if (name === 'brat') { const buffer = await media.createBratSticker(arg); return sendFile(sendMedia,chatId,'sendSticker',buffer,'sticker.webp','image/webp','',replyTo); } const buffer = await media.createBratVideo(arg); return sendFile(sendMedia,chatId,'sendVideo',buffer,'brat.mp4','video/mp4','Brat video.',replyTo);},`telegram-${name}`,mediaQueueOptions(`/${name}`)); }
    catch (error) { return respond(error.message || 'Pembuatan media gagal.'); }
  }
  if (name === 'hd' || name === 'hdv' || name === 'sa') {
    try {
      return await withResourceJob(async()=>{
        const media = await import('../bot/src/media-tools.js');
        const source = await readTelegramMedia(quoted, env.TELEGRAM_OWNER_BOT_TOKEN, fetchImpl);
        if (name === 'hd') return sendFile(sendMedia,chatId,'sendPhoto',await media.upscaleImage(source),'upscaled.jpg','image/jpeg','Foto di-upscale lokal.',replyTo);
        if (name === 'hdv') return sendFile(sendMedia,chatId,'sendVideo',await media.improveVideo(source),'enhanced.mp4','video/mp4','Video diproses lokal; durasi/resolusi dibatasi mode server.',replyTo);
        const sticker = await media.stickerFromVideo(source);
        await sendFile(sendMedia,chatId,'sendDocument',sticker,'video-sticker.webp','image/webp','Sticker animasi (dokumen Telegram).',replyTo);
        try {
          const audio = await media.extractVideoAudio(source);
          await sendFile(sendMedia,chatId,'sendVoice',audio,'audio.ogg','audio/ogg','Audio video dikirim terpisah. Deteksi desahan/dewasa belum tersedia.',replyTo);
          return respond('Sticker dan audio OGG/Opus dikirim terpisah; Telegram tidak menggabungkan suara ke sticker.');
        } catch(error) { return respond(`Sticker berhasil dibuat, tetapi audio tidak tersedia: ${error.message || 'video mungkin tidak memiliki audio.'}`); }
      },`telegram-${name}`,mediaQueueOptions(`/${name}`));
    } catch (error) { return respond(error.message || 'Pemrosesan media gagal.'); }
  }
  if (['open','close','groupinfo','linkgc','nolink','nohina','noubhpgm','nosa18+'].includes(name)) {
    if (!['group','supergroup'].includes(message.chat.type)) return respond('Perintah ini hanya dapat dipakai di grup.');
    const result = await groupCommand(name,arg,{message,env,fetchImpl});
    return respond(result);
  }
  return respond(`Perintah tidak dikenal: /${name}. Ketik /menu.`);
}
async function groupCommand(name,arg,{message,env,fetchImpl}) {
  const chatId=message.chat.id, token=env.TELEGRAM_OWNER_BOT_TOKEN, owner=String(env.OWNER_CHAT_ID||'');
  const actor=String(message.from?.id||'');
  if (actor!==owner) return 'Hanya owner bot yang dapat mengubah fitur grup.';
  const chatInfo=await telegramCall(token,'getChat',{chat_id:chatId},fetchImpl);
  const ownerInfo=await telegramCall(token,'getChatMember',{chat_id:chatId,user_id:actor},fetchImpl);
  if (!['creator','administrator'].includes(ownerInfo?.status)) return 'Owner harus menjadi admin grup.';
  const me=await telegramCall(token,'getMe',{},fetchImpl);
  const botInfo=await telegramCall(token,'getChatMember',{chat_id:chatId,user_id:me.id},fetchImpl);
  if (!['creator','administrator'].includes(botInfo?.status)) return 'Jadikan bot admin grup dulu.';
  if(name==='groupinfo') return `${chatInfo.title||'Grup'}\nID: ${chatId}\nAnggota: ${chatInfo.member_count ?? 'tidak tersedia'}`;
  if(name==='linkgc') return (await telegramCall(token,'exportChatInviteLink',{chat_id:chatId},fetchImpl));
  if(name==='open'||name==='close') {
    if(name==='close') {
      const prior=chatInfo.permissions||{can_send_messages:true,can_send_audios:true,can_send_documents:true,can_send_photos:true,can_send_videos:true,can_send_video_notes:true,can_send_voice_notes:true,can_send_polls:true,can_send_other_messages:true,can_add_web_page_previews:true};
      await setTelegramGroup(chatId,{priorPermissions:prior,groupClosed:true});
      await telegramCall(token,'setChatPermissions',{chat_id:chatId,permissions:{can_send_messages:false}},fetchImpl);
      return 'Grup ditutup untuk anggota. Admin tetap dapat mengirim.';
    }
    const saved=await getTelegramGroup(chatId);
    const permissions=saved.priorPermissions||{can_send_messages:true,can_send_audios:true,can_send_documents:true,can_send_photos:true,can_send_videos:true,can_send_video_notes:true,can_send_voice_notes:true,can_send_polls:true,can_send_other_messages:true,can_add_web_page_previews:true};
    await telegramCall(token,'setChatPermissions',{chat_id:chatId,permissions},fetchImpl);
    await setTelegramGroup(chatId,{groupClosed:false});
    return 'Grup dibuka kembali.';
  }
  if(name==='nolink'||name==='nohina') { const on=arg.toLowerCase()!=='off'; await setTelegramGroup(chatId,{[name]:on}); return `${name} ${on?'diaktifkan':'dimatikan'}; data aturan disimpan di data/telegram-state.json.`; }
  if(name==='nosa18+') return 'Deteksi sticker/audio desahan tidak tersedia dan tidak dijalankan otomatis.';
  return 'Telegram tidak menyediakan event tepercaya untuk mendeteksi dan memulihkan perubahan deskripsi grup; fitur noubhpgm tidak tersedia.';
}
const LINK_RE=/(?:https?:\/\/|www\.|t\.me\/|telegram\.me\/)/i;
const INSULT_RE=/\b(?:anjing|bangsat|kontol|memek|tolol|goblok|bajingan)\b/i;
export async function moderateTelegramUpdate(update,{env=process.env,fetchImpl=fetch}={}) {
  const message=update?.message;
  if(!message || !['group','supergroup'].includes(message.chat?.type) || !message.text) return false;
  const flags=await getTelegramGroup(message.chat.id);
  const token=env.TELEGRAM_OWNER_BOT_TOKEN;
  if(flags.nolink && LINK_RE.test(message.text)) {
    const member=await telegramCall(token,'getChatMember',{chat_id:message.chat.id,user_id:message.from?.id},fetchImpl);
    if(!['creator','administrator'].includes(member?.status)) { await telegramCall(token,'deleteMessage',{chat_id:message.chat.id,message_id:message.message_id},fetchImpl); return true; }
  }
  if(flags.nohina && INSULT_RE.test(message.text)) {
    const member=await telegramCall(token,'getChatMember',{chat_id:message.chat.id,user_id:message.from?.id},fetchImpl);
    if(!['creator','administrator'].includes(member?.status)) {
      await telegramCall(token,'deleteMessage',{chat_id:message.chat.id,message_id:message.message_id},fetchImpl);
      const key=`${message.chat.id}:${message.from?.id}`,count=(moderationCounts.get(key)||0)+1;moderationCounts.set(key,count);
      await telegramCall(token,'sendMessage',{chat_id:message.chat.id,text:`Peringatan ${Math.min(count,4)}/4: hindari hinaan. Pesan dihapus; pelanggaran berulang perlu ditangani admin.`,reply_to_message_id:message.message_id},fetchImpl);
      return true;
    }
  }
  return false;
}
export async function handleTelegramUpdate(update, { env=process.env, sendMessage, sendMedia, fetchImpl=fetch, now=()=>new Date(), mediaServices }={}) {
  const message=update?.message;
  if (!message?.chat) return {ignored:true};
  const privateOwner=message.chat.type==='private' && String(message.chat.id)===String(env.OWNER_CHAT_ID||'') && (!message.from || String(message.from.id)===String(env.OWNER_CHAT_ID||''));
  if(!privateOwner) return {ignored:true};
  const text=String(message.text||message.caption||'').slice(0,12000);
  if(!text) return {ignored:true};
  const chatId=message.chat.id;
  if (privateOwner && !history.has(String(chatId))) { const memory = await getTelegramMemory(chatId); history.set(String(chatId), memory.rows.map(({ role, content }) => ({ role, content }))); }
  const send=async(id,body,opts={})=>{ if(!sendMessage) return; await sendMessage(id,body,opts); };
  const command=commandOf(text);
  let answer;
  if(command) {
    try { answer=await dispatch(command,{message,chatId,userId:message.from?.id||chatId,env,sendMessage:send,sendMedia,fetchImpl,now,persistMemory:privateOwner,mediaServices}); }
    catch(error) { answer=error?.message||'Perintah gagal dijalankan.'; }
  } else {
    // Balasan teks polos diprioritaskan untuk alur owner (/addcode, /give) yang sedang aktif.
    // Caption dokumen/foto dihitung sebagai balasan juga, supaya alur tidak "hilang"
    // saat owner membalas pakai pesan berisi lampiran.
    const wizardText = String(text || message.document?.caption || message.video?.caption || message.photo?.slice?.(-1)?.[0]?.caption || '').trim();
    const pending = flowGet(chatId);
    if (pending?.kind === 'addcode') {
      try { answer = await addcodeFlowStep({ chatId, userId: message.from?.id || chatId, env, text: wizardText }); }
      catch (error) { flowClear(chatId); answer = `Alur addcode berhenti: ${String(error?.message || error).slice(0, 200)}`; }
    } else if (pending?.kind === 'give') {
      answer = await runPendingGive({ chatId, userId: message.from?.id || chatId, env, text: wizardText, fetchImpl, sendMedia, sendMessage: send, replyTo: message.message_id, now });
    } else {
      try { answer=await runTool(text,fetchImpl,now); }
      catch(error) { answer=error?.message||'Tool gagal dijalankan.'; }
      if(!answer) {
        const key=String(chatId), rows=history.get(key)||[];
        answer=await askAI(selectedAIProvider(),`${SYSTEM_PROMPT}\n\nPesan owner: ${text}`,rows);
        await remember(key,'user',text,privateOwner); await remember(key,'assistant',answer,privateOwner);
      }
    }
  }
  answer=String(answer||'Selesai.').slice(0,MAX_REPLY);
  if(sendMessage && answer) await send(chatId,answer,{replyTo:message.message_id});
  return {ignored:false,answer};
}
export async function sendTelegramMessage(token, chatId, text, fetchImpl=fetch, options={}) {
  const payload={chat_id:chatId,text:String(text).slice(0,MAX_REPLY)};
  if(options.replyTo) payload.reply_to_message_id=options.replyTo;
  const response=await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(12000)});
  if(!response.ok) throw new Error(`Telegram send failed: HTTP ${response.status}`);
}
export async function sendTelegramMedia(token,chatId,{method,buffer,filename,mime,caption,replyTo},fetchImpl=fetch) {
  const form=new FormData(); form.set('chat_id',String(chatId));
  if(caption) form.set('caption',String(caption).slice(0,900));
  if(replyTo) form.set('reply_to_message_id',String(replyTo));
  const field={sendPhoto:'photo',sendVideo:'video',sendAudio:'audio',sendVoice:'voice',sendSticker:'sticker',sendDocument:'document'}[method];
  if(!field) throw new Error('Tipe media Telegram tidak didukung.');
  form.set(field,new Blob([buffer],{type:mime||'application/octet-stream'}),filename||'media.bin');
  const response=await fetchImpl(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',body:form,signal:AbortSignal.timeout(45000)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.ok) throw new Error(`Telegram gagal mengirim media (${method}).`);
}
export async function startTelegramPolling({env=process.env,fetchImpl=fetch,logger=console}={}) {
  const token=env.TELEGRAM_OWNER_BOT_TOKEN;
  if(!token || !env.OWNER_CHAT_ID) throw new Error('TELEGRAM_OWNER_BOT_TOKEN dan OWNER_CHAT_ID wajib diisi.');
  let offset=0, stopping=false;
  const stop=()=>{stopping=true;};
  while(!stopping) {
    try {
      const url=`https://api.telegram.org/bot${token}/getUpdates?timeout=50&allowed_updates=${encodeURIComponent(JSON.stringify(['message']))}${offset?`&offset=${offset}`:''}`;
      const response=await fetchImpl(url,{signal:AbortSignal.timeout(65000)});
      const data=await response.json().catch(()=>({}));
      if(!response.ok||!data.ok) throw new Error(`getUpdates HTTP ${response.status}`);
      for(const update of data.result||[]) {
        offset=Math.max(offset,Number(update.update_id||0)+1);
        try { await handleTelegramUpdate(update,{env,fetchImpl,sendMessage:(id,text,opts)=>sendTelegramMessage(token,id,text,fetchImpl,opts),sendMedia:(id,file)=>sendTelegramMedia(token,id,file,fetchImpl)}); }
        catch(error) { logger.error?.(`[telegram] update gagal: ${error?.message||'unknown'}`); }
      }
    } catch(error) {
      if(stopping) break;
      logger.error?.(`[telegram] polling gagal; coba lagi: ${error?.message||'unknown'}`);
      await new Promise(resolve=>setTimeout(resolve,3000));
    }
  }
  return {stop};
}
