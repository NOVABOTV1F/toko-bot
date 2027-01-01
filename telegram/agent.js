import { isIP } from 'node:net';
import path from 'node:path';
import { askAI, selectedAIProvider } from '../bot/src/ai.js';
import { clearTelegramMemory, getTelegramGroup, getTelegramMemory, getTelegramResearch, saveTelegramResearch, setTelegramGroup, setTelegramMemory } from './state.js';
import { channelLimits, getResourceLimits, withResourceJob } from '../bot/src/resource-queue.js';
import { validSource } from '../bot/src/naze-api.js';
import { downloadQueueOptions, runDownloadFlow } from '../bot/src/download-flow.js';
import { deleteDownloadHistory, listDownloadHistory, recordDownloadHistory } from './store-state.js';
import { deleteDownloadedFile } from '../bot/src/local-downloader.js';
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
  return ['TOKO DIGITAL LINA BOT · menu', '', 'AI owner: /ai (v1 Gemini, v2 Groq, v3 OpenRouter)' , 'Owner: /o, /keys, /usekey-v1-1, /useprovider-v1, /useprovider-auto (v1 Gemini, v2 Groq, v3 OpenRouter)', 'Kemampuan & batas nyata: /capabilities', 'Pencarian: /search, /ytmch (kolase thumbnail + tautan YouTube), /ytmusicsearch', 'Media: /play (MP4 dulu, lalu MP3, lalu lirik jika tersedia), ' + menuList([...mediaCommands].filter(name => name !== 'play')),
  'Bersih-bersih: /riwayat (12 unduhan terakhir + file yang masih di server), /hapus <nomor>, /hapussemua ya, /beresi (sapu file sisa tanpa riwayat)',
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
    .replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}
function cleanReason(error) {
  return String(error?.message || error || 'gagal')
    .replace(/https?:\/\/\S+/gi, '[tautan disamarkan]')
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]')
    .replace(/\b([A-Z0-9_]*(?:TOKEN|API[_-]?KEY|PASSWORD|SECRET)[A-Z0-9_]*)\s*[:=]\s*[^\s,;]+/gi, '$1=[disamarkan]')
    .replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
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
  if (name === 'capabilities') return respond('KEMAMPUAN AGENT OWNER\nAI chat: /ai. Backend AI: v1 Gemini, v2 Groq, v3 OpenRouter (bukan batas kemampuan). Pencarian: /search, /ytmch (kolase thumbnail + tautan YouTube), /ytmusicsearch. Media: /play, /mp3, /tt, /brat, /bratpjg, /hd, /hdv, /sa, /genefoto (bergantung tool, sumber, dan konfigurasi server). Utilitas: /ping, /infocuaca, /artikan, /kamus, /math, game lokal. Riwayat & bersih-bersih: /riwayat, /hapus <nomor>, /hapussemua ya, /beresi (menghapus permanen file hasil unduhan milikmu saja, tidak menyentuh source/config/data sesi). Batas unduh jalur Telegram: MP3 80 MB (durasi bebas) dengan bitrate disesuaikan agar muat dikirim, MP4 mengikuti batas standar Bot API 50 MB (target aman 47 MB, kualitas diturunkan otomatis); kalau benar-benar tidak muat, hasil dibatalkan/diarsipkan di server dan bisa kamu hapus sendiri. Jalur WhatsApp lebih longgar: MP4 sampai 180 MB dan MP3 80 MB. Owner: pengelolaan key/provider, status, akses media WA, kebijakan AI pelanggan, serta tinjau stok/order/deposit/transfer toko. Code-agent: baca source aman dan usulkan patch satu file; penerapan perlu perintah konfirmasi, backup, tes, rollback jika gagal. Batas: hanya DM owner; tidak ada shell bebas, deploy/push/restart otomatis, atau akses panel provider; aktivasi order bukan pemasangan otomatis. Jangan kirim secret lewat chat.');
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
  if (name === 'play' || name === 'mp3' || name === 'tt') {
    if (!arg) return respond(`Format: /${name} <tautan YouTube/TikTok/X>.`);
    try { validSource(arg); } catch (error) { return respond(error?.message || 'Tautan sumber tidak didukung.'); }
    const isOwnerRequest = String(userId || chatId) === String(env.OWNER_CHAT_ID || '');
    const wantVideo = name === 'play';
    const wantLyrics = name === 'play';
    const queueMeta = downloadQueueOptions({ label: name, owner: isOwnerRequest, notify: text => sendMessage(chatId, text, { replyTo }) });
    // Jalur Telegram: ikut batas standar Bot API (video <=50 MB, auto-optimize <=47 MB).
    const limits = channelLimits('telegram');
    try {
      return await withResourceJob(async () => {
        await sendMessage(chatId, '──────── DOWNLOADER · TOKO DIGITAL LINA ────────\nStatus: permintaan diterima; sedang memeriksa sumber dan menyiapkan unduhan. Urutan kirim: MP4 → MP3 → lirik. Tanpa klaim palsu dan tanpa progress bohong.', { replyTo });
        const mod = mediaServices || await getExternalModules();
        const music = await import('../bot/src/music.js');
        const services = { ...mod, getTimedLyrics: (url, opts) => music.getTimedLyrics(url, opts), fetchImpl };
        const summary = await runDownloadFlow({
          source: arg,
          video: wantVideo,
          audio: true,
          lyrics: wantLyrics,
          channel: 'telegram',
          services,
          limits,
          owner: isOwnerRequest,
          notify: text => sendMessage(chatId, text, { replyTo }),
          notifyOwner: isOwnerRequest ? null : (text => sendMessage(String(env.OWNER_CHAT_ID), text).catch(() => {})),
          sendVideo: file => sendFile(sendMedia, chatId, 'sendVideo', file.buffer, 'video.mp4', file.mime || 'video/mp4', `${file.title || 'Video'}\n${file.sendLimitNotice || ''}`.slice(0, 900), replyTo),
          sendAudio: file => sendFile(sendMedia, chatId, 'sendAudio', file.buffer, 'audio.mp3', file.mime || 'audio/mpeg', `${file.title || 'Audio'}\n${file.sendLimitNotice || ''}`.slice(0, 900), replyTo),
          sendLyrics: timed => sendFile(sendMedia, chatId, 'sendDocument', Buffer.from(timed.lrc, 'utf8'), `${timed.title || 'lirik'}.lrc`, 'text/plain', 'Lirik bertimestamp (.lrc).', replyTo),
        });
        await rememberDownloads(chatId, arg, summary, env);
        const ok = [summary.video?.ok && 'MP4', summary.audio?.ok && 'MP3', summary.lyrics?.ok && 'lirik'].filter(Boolean);
        const reasons = [];
        if (wantVideo && summary.video && !summary.video.ok) reasons.push(`MP4 - Layanan online: ${cleanReason(summary.video.raw?.primaryError)}; downloader lokal: ${cleanReason(summary.video.raw?.fallbackError)}`);
        if (summary.audio && !summary.audio.ok) reasons.push(`MP3 - Layanan online: ${cleanReason(summary.audio.raw?.primaryError)}; downloader lokal: ${cleanReason(summary.audio.raw?.fallbackError)}`);
        if (ok.length) return `Selesai, media terkirim: ${ok.join(', ')}.${reasons.length ? `
Masih gagal: ${reasons.join(' | ')}` : ''}`;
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
    try { answer=await runTool(text,fetchImpl,now); }
    catch(error) { answer=error?.message||'Tool gagal dijalankan.'; }
    if(!answer) {
      const key=String(chatId), rows=history.get(key)||[];
      answer=await askAI(selectedAIProvider(),`${SYSTEM_PROMPT}\n\nPesan owner: ${text}`,rows);
      await remember(key,'user',text,privateOwner); await remember(key,'assistant',answer,privateOwner);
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
