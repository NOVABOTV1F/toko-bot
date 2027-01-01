import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const queuePaths = () => {
  const root = path.resolve(process.env.RESOURCE_QUEUE_DIR || 'data/resource-queue');
  return { lockDir: path.join(root, 'active'), waitingDir: path.join(root, 'waiting') };
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let admissionTail = Promise.resolve();
async function reserveInCallOrder(reserve) {
  const previous = admissionTail.catch(() => {});
  let release;
  admissionTail = new Promise((resolve) => { release = resolve; });
  await previous;
  try { return await reserve(); } finally { release(); }
}
const enabled = (value) => /^(1|true|yes|on)$/i.test(String(value || ''));

/**
 * Batas resource server Tokopetro (RAM 1 GB, CPU 120%, disk 4 GB).
 * Semua nilai dibclamp agar env yang keliru tidak membuat worker membengkak.
 */
export function getResourceLimits(env = process.env) {
  const smokeTest = enabled(env.SMOKE_TEST_MODE);
  const number = (value, fallback, min, max) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
  };
  // Target file unduhan mengikuti permintaan owner: MP3 maksimal 80 MB (tanpa batas durasi),
  // MP4 maksimal 180 MB. Batas KIRIM Telegram Bot API tetap 50 MB (bukan batasan kode kami).
  const inputCeiling = smokeTest ? 8 : 200;
  const audioCeiling = smokeTest ? 8 : 80;
  const videoCeiling = smokeTest ? 8 : 180;
  return {
    smokeTest,
    maxInputBytes: number(env.MEDIA_MAX_INPUT_MB, smokeTest ? 8 : 80, 1, inputCeiling) * 1024 * 1024,
    maxDurationSeconds: number(env.MEDIA_MAX_DURATION_SEC, smokeTest ? 5 : 10, 1, smokeTest ? 5 : 30),
    // Hanya satu job berat yang berjalan paralel di server 1 GB RAM.
    maxActiveJobs: 1,
    maxQueuedJobs: number(env.RESOURCE_MAX_QUEUED_JOBS, 6, 1, 24),
    minFreeDiskBytes: number(env.MEDIA_MIN_FREE_DISK_MB, 180, 180, 2048) * 1024 * 1024,
    // Durasi MP3 bebas secara default (batas lama 70 menit dinaikkan jadi 24 jam);
    // ukuran file 80 MB yang kini jadi penjaga utama. Owner tetap bisa membatasi via env.
    maxAudioMinutes: number(env.MP3_MAX_DURATION_MIN, smokeTest ? 5 : 1440, 1, smokeTest ? 5 : 10080),
    // Batas ukuran hasil per jenis (MB): MP3 <= 80, MP4 <= 180.
    maxAudioMb: number(env.MP3_MAX_MB, audioCeiling, 1, audioCeiling),
    maxAudioBytes: number(env.MP3_MAX_MB, audioCeiling, 1, audioCeiling) * 1024 * 1024,
    maxVideoMb: number(env.MP4_MAX_MB, videoCeiling, 1, videoCeiling),
    maxVideoBytes: number(env.MP4_MAX_MB, videoCeiling, 1, videoCeiling) * 1024 * 1024,
    // Target ukuran hasil unduhan umum (MB) dan batas kirim Telegram (MB).
    maxDownloadMb: number(env.DOWNLOAD_MAX_MB, smokeTest ? 8 : videoCeiling, 1, inputCeiling),
    maxDownloadBytes: number(env.DOWNLOAD_MAX_MB, smokeTest ? 8 : videoCeiling, 1, inputCeiling) * 1024 * 1024,
    sendLimitMb: number(env.TELEGRAM_SEND_LIMIT_MB, 50, 1, 200),
    // Target aman agar MP4 tetap bisa dikirim bot (di bawah 50 MB): kualitas diturunkan otomatis.
    sendSafeMb: number(env.TELEGRAM_SEND_SAFE_MB, smokeTest ? 6 : 47, 1, 50),
    sendSafeBytes: number(env.TELEGRAM_SEND_SAFE_MB, smokeTest ? 6 : 47, 1, 50) * 1024 * 1024,
    // Job biasa tidak boleh kelaparan karena job kecil terus datang (ms).
    starvationMs: number(env.RESOURCE_STARVATION_MS, 45_000, 5_000, 600_000),
  };
}

/* ── Batas per-channel pengiriman ────────────────────────────────────────
   Telegram Bot API dan WhatsApp (Baileys) punya batas kirim yang berbeda,
   jadi target unduhan tidak boleh disamakan. */
const CHANNEL_NAMES = {
  telegram: 'telegram', tg: 'telegram', 'telegram-bot': 'telegram',
  whatsapp: 'whatsapp', wa: 'whatsapp', 'whatsapp-bot': 'whatsapp', baileys: 'whatsapp',
};
export function normalizeChannel(channel) {
  return CHANNEL_NAMES[String(channel || '').trim().toLowerCase()] || 'telegram';
}

/**
 * Batas efektif untuk channel pengiriman tertentu.
 * - telegram: patokan "standar" = batas nyata Bot API 50 MB. Video tidak dipaksa
 *   sampai 180 MB; kualitas diturunkan otomatis sampai di bawah batas aman kirim
 *   (default 47 MB) supaya file selalu bisa terkirim. MP3 tetap boleh diunduh
 *   sampai 80 MB, tapi bitrate disesuaikan agar muat dikirim; kalau tetap tidak
 *   muat, file disimpan di server dan user diberi pesan jujur.
 * - whatsapp: longgar (target MP4 180 MB, MP3 80 MB) karena Baileys tidak
 *   terikat batas 50 MB Telegram. Batas nyata WhatsApp per akun/perangkat bisa
 *   lebih kecil dan belum diverifikasi di server, makanya tetap ada batas
 *   WA_SEND_LIMIT_MB yang bisa owner turunkan.
 */
export function channelLimits(channel = 'telegram', env = process.env) {
  const base = getResourceLimits(env);
  const number = (value, fallback, min, max) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
  };
  const name = normalizeChannel(channel);
  if (name === 'whatsapp') {
    const sendLimitMb = number(env.WA_SEND_LIMIT_MB, base.smokeTest ? 8 : base.maxVideoMb, 1, 2048);
    const sendSafeMb = number(env.WA_SEND_SAFE_MB, Math.min(sendLimitMb, base.maxVideoMb), 1, sendLimitMb);
    return {
      ...base,
      channel: 'whatsapp',
      sendLimitMb, sendLimitBytes: sendLimitMb * 1024 * 1024,
      sendSafeMb, sendSafeBytes: sendSafeMb * 1024 * 1024,
      maxVideoMb: Math.min(base.maxVideoMb, sendLimitMb),
      maxVideoBytes: Math.min(base.maxVideoMb, sendLimitMb) * 1024 * 1024,
      maxDownloadMb: Math.min(base.maxDownloadMb, sendLimitMb),
      maxDownloadBytes: Math.min(base.maxDownloadMb, sendLimitMb) * 1024 * 1024,
    };
  }
  const sendLimitMb = base.sendLimitMb;
  const sendSafeMb = base.sendSafeMb;
  // Video Telegram ikut batas standar Bot API: tidak ada gunanya mengunduh 180 MB
  // yang pasti ditolak Telegram, dan hanya memakan disk 4 GB.
  const maxVideoMb = Math.min(base.maxVideoMb, sendLimitMb);
  return {
    ...base,
    channel: 'telegram',
    sendLimitMb, sendLimitBytes: sendLimitMb * 1024 * 1024,
    sendSafeMb, sendSafeBytes: sendSafeMb * 1024 * 1024,
    maxVideoMb, maxVideoBytes: maxVideoMb * 1024 * 1024,
    maxDownloadMb: Math.min(base.maxDownloadMb, sendLimitMb),
    maxDownloadBytes: Math.min(base.maxDownloadMb, sendLimitMb) * 1024 * 1024,
  };
}

export async function getFreeDiskBytes(root = process.cwd()) {
  if (typeof fs.statfs !== 'function') throw new Error('Node.js tidak mendukung pemeriksaan ruang disk; gunakan Node.js 22 atau lebih baru.');
  try {
    const info = await fs.statfs(root);
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    throw new Error('Ruang disk server tidak dapat diperiksa; job media tidak dijalankan demi keamanan.');
  }
}

async function ensureDirs(paths) {
  await fs.mkdir(paths.lockDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(paths.waitingDir, { recursive: true, mode: 0o700 });
}
async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
}
async function processAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}
async function staleLock(file, maxAgeMs = 10 * 60 * 1000) {
  try {
    const stat = await fs.stat(file);
    if (Date.now() - stat.mtimeMs < maxAgeMs) return false;
    const data = await readJson(file);
    if (await processAlive(Number(data?.pid))) return false;
    await fs.unlink(file).catch(() => {});
    return true;
  } catch (error) { return error.code === 'ENOENT'; }
}
async function acquireLock(token, lockDir) {
  const file = path.join(lockDir, '0.lock');
  try {
    const handle = await fs.open(file, 'wx', 0o600);
    await handle.writeFile(JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }));
    await handle.close();
    return file;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    await staleLock(file);
    return null;
  }
}

/**
 * Urutan antrean:
 * 1) job owner didahulukan (real-time),
 * 2) lalu job dengan ukuran hasil terkecil bila metadata ukuran tersedia,
 * 3) FIFO untuk ukuran sama / tidak diketahui.
 * Job yang menunggu lebih dari `starvationMs` naik ke depan agar tidak kelaparan.
 */
async function queueRows(waitingDir) {
  const files = await fs.readdir(waitingDir).catch(() => []);
  const rows = [];
  for (const name of files) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(waitingDir, name), data = await readJson(file);
    if (!data || !Number.isFinite(data.createdAt)) { await fs.unlink(file).catch(() => {}); continue; }
    const alive = await processAlive(Number(data.pid));
    if (!alive) { await fs.unlink(file).catch(() => {}); continue; }
    rows.push({
      name,
      file: path.join(waitingDir, name),
      sequence: Number.isSafeInteger(data.sequence) ? data.sequence : data.createdAt,
      createdAt: data.createdAt,
      label: String(data.label || 'media').slice(0, 40),
      owner: data.owner === true,
      sizeBytes: Number.isFinite(data.sizeBytes) && data.sizeBytes > 0 ? data.sizeBytes : null,
    });
  }
  return rows.sort(queueComparator(Date.now(), getResourceLimits().starvationMs));
}

export function queueComparator(now = Date.now(), starvationMs = 45_000) {
  return (a, b) => {
    const starvedA = now - a.createdAt >= starvationMs;
    const starvedB = now - b.createdAt >= starvationMs;
    if (a.owner !== b.owner) return a.owner ? -1 : 1;
    if (starvedA !== starvedB) return starvedA ? -1 : 1;
    const sizeA = starvedA ? -1 : a.sizeBytes;
    const sizeB = starvedB ? -1 : b.sizeBytes;
    // -1 (size tidak diketahui) diperlakukan sama agar tetap FIFO, tetapi diketahui dulu.
    if ((sizeA === null) !== (sizeB === null)) return sizeA === null ? 1 : -1;
    if (sizeA !== sizeB) return (sizeA ?? 0) - (sizeB ?? 0);
    return a.sequence - b.sequence || a.name.localeCompare(b.name);
  };
}

async function queueHead(waitingDir) { return queueRows(waitingDir); }

async function reserveWaitingFile(waitingDir, maxQueuedJobs, token, meta) {
  const guard = path.join(waitingDir, 'admission.lock'), deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    let handle;
    try { handle = await fs.open(guard, 'wx', 0o600); }
    catch (error) { if (error.code !== 'EEXIST') throw error; await staleLock(guard, 30_000); await sleep(10); continue; }
    try {
      await handle.writeFile(JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }));
      const waiting = await queueHead(waitingDir);
      // Antrean yang masih ada ruang selalu menerima job; kapasitas hanya dibatasi saat penuh.
      if (waiting.length >= maxQueuedJobs && !meta.owner) return null;
      // Job owner tetap dibatasi keras (3x kapasitas) supaya tidak menumpuk tanpa batas.
      if (waiting.length >= maxQueuedJobs * 3) return null;
      const sequenceFile = path.join(waitingDir, 'queue-sequence');
      const prior = await readJson(sequenceFile);
      const sequence = Number.isSafeInteger(prior?.sequence) && prior.sequence > 0 ? prior.sequence + 1 : 1;
      await fs.writeFile(sequenceFile, JSON.stringify({ sequence }), { mode: 0o600 });
      const file = path.join(waitingDir, `${String(sequence).padStart(16, '0')}-${token}.json`);
      await fs.writeFile(file, JSON.stringify({
        token, pid: process.pid, createdAt: Date.now(), sequence,
        label: String(meta.label || 'media').slice(0, 40),
        owner: meta.owner === true,
        sizeBytes: Number.isFinite(meta.sizeBytes) && meta.sizeBytes > 0 ? Math.round(meta.sizeBytes) : null,
      }), { flag: 'wx', mode: 0o600 });
      return file;
    } finally {
      await handle.close().catch(() => {});
      await fs.unlink(guard).catch(() => {});
    }
  }
  throw new Error('Antrean media sedang sibuk; coba lagi nanti.');
}
async function notifyQueued(onQueued, details) {
  if (!onQueued) return;
  try { await onQueued(details); } catch { /* Chat notification must not cancel the queued work. */ }
}

/** Status antrean untuk perintah owner (/antrean): siapa aktif, siapa menunggu, urutan, dan ukuran. */
export async function getQueueStatus(options = {}) {
  const paths = queuePaths();
  const limits = channelLimits(options.channel || 'telegram', options.env || process.env);
  const activeFile = path.join(paths.lockDir, '0.lock');
  const active = await readJson(activeFile);
  const waiting = await queueRows(paths.waitingDir);
  let freeDiskBytes = null;
  try { freeDiskBytes = await getFreeDiskBytes(); } catch {}
  return {
    limits,
    active: active?.token ? { label: String(active.label || 'media'), pid: Number(active.pid) || null, since: Number(active.createdAt) || null } : null,
    waiting: waiting.map((row, index) => ({
      position: index + 1,
      label: row.label,
      owner: row.owner,
      sizeBytes: row.sizeBytes,
      waitedMs: Math.max(0, Date.now() - row.createdAt),
    })),
    freeDiskBytes,
  };
}

/** Antrean job berat: satu worker aktif, penjadwalan owner-prioritas lalu ukuran terkecil. */
export async function withResourceJob(task, label = 'media', options = {}) {
  if (typeof task !== 'function') throw new TypeError('Task resource harus berupa fungsi.');
  const { maxQueuedJobs, minFreeDiskBytes } = getResourceLimits(options.env || process.env);
  const paths = queuePaths();
  const token = randomUUID();
  const meta = { label, owner: options.owner === true, sizeBytes: options.sizeBytes };
  const waitingFile = await reserveInCallOrder(async () => {
    await ensureDirs(paths);
    return reserveWaitingFile(paths.waitingDir, maxQueuedJobs, token, meta);
  });
  if (!waitingFile) {
    throw new Error(`Server sedang sibuk; antrean media penuh (maksimal ${maxQueuedJobs} job menunggu). Job belum dimulai, silakan kirim ulang setelah ada yang selesai.`);
  }
  let lock = null, notified = 0;
  const tellQueued = async (details) => {
    if (details.position === notified) return;
    notified = details.position;
    await notifyQueued(options.onQueued, details);
  };
  try {
    while (!lock) {
      const waiting = await queueHead(paths.waitingDir);
      const index = waiting.findIndex((row) => row.name === path.basename(waitingFile));
      if (index < 0) throw new Error('Antrean media terputus; kirim ulang permintaan.');
      const activeLock = path.join(paths.lockDir, '0.lock');
      const active = await fs.access(activeLock).then(() => true, () => false);
      // Lock mati tapi file belum terhapus (proses crash): bersihkan agar tidak macet permanen.
      if (active) {
        const holder = await readJson(activeLock);
        if (holder && !(await processAlive(Number(holder.pid)))) {
          const stat = await fs.stat(activeLock).catch(() => null);
          if (!stat || Date.now() - stat.mtimeMs > 60_000) await fs.unlink(activeLock).catch(() => {});
        }
      }
      const busy = await fs.access(activeLock).then(() => true, () => false);
      if (index > 0 || busy) await tellQueued({ label, position: index + (busy ? 2 : 1), reason: 'busy' });
      if (index === 0 && !busy) {
        const freeBytes = await (options.diskFreeBytesProvider || getFreeDiskBytes)();
        if (freeBytes < minFreeDiskBytes) {
          await tellQueued({ label, position: 1, reason: 'disk', freeBytes, minFreeDiskBytes });
          await sleep(1000);
          continue;
        }
        lock = await acquireLock(token, paths.lockDir);
        if (lock) {
          await fs.writeFile(lock, JSON.stringify({ token, pid: process.pid, label: String(label).slice(0, 40), createdAt: Date.now() })).catch(() => {});
          await fs.unlink(waitingFile).catch(() => {});
        }
      }
      if (!lock) await sleep(125);
    }
    return await task();
  } finally {
    await fs.unlink(waitingFile).catch(() => {});
    if (lock) {
      const data = await readJson(lock);
      if (data?.token === token) await fs.unlink(lock).catch(() => {});
    }
  }
}
