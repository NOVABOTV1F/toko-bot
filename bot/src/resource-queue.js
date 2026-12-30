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

export function getResourceLimits(env = process.env) {
  const smokeTest = enabled(env.SMOKE_TEST_MODE);
  const number = (value, fallback, min, max) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
  };
  return {
    smokeTest,
    maxInputBytes: number(env.MEDIA_MAX_INPUT_MB, smokeTest ? 8 : 80, 1, smokeTest ? 8 : 80) * 1024 * 1024,
    maxDurationSeconds: number(env.MEDIA_MAX_DURATION_SEC, smokeTest ? 5 : 10, 1, smokeTest ? 5 : 30),
    // All disk-heavy media/download jobs share one slot, even outside smoke-test mode.
    maxActiveJobs: 1,
    maxQueuedJobs: number(env.RESOURCE_MAX_QUEUED_JOBS, 6, 1, 6),
    minFreeDiskBytes: number(env.MEDIA_MIN_FREE_DISK_MB, 180, 180, 2048) * 1024 * 1024,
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
async function queueHead(waitingDir) {
  const files = await fs.readdir(waitingDir).catch(() => []);
  const rows = [];
  for (const name of files) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(waitingDir, name), data = await readJson(file);
    if (!data || !Number.isFinite(data.createdAt)) { await fs.unlink(file).catch(() => {}); continue; }
    const alive = await processAlive(Number(data.pid));
    if (!alive) { await fs.unlink(file).catch(() => {}); continue; }
    rows.push({ name, sequence: Number.isSafeInteger(data.sequence) ? data.sequence : data.createdAt, createdAt: data.createdAt });
  }
  rows.sort((a, b) => a.sequence - b.sequence || a.name.localeCompare(b.name));
  return rows;
}
async function reserveWaitingFile(waitingDir, maxQueuedJobs, token) {
  const guard = path.join(waitingDir, 'admission.lock'), deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    let handle;
    try { handle = await fs.open(guard, 'wx', 0o600); }
    catch (error) { if (error.code !== 'EEXIST') throw error; await staleLock(guard, 30_000); await sleep(10); continue; }
    try {
      await handle.writeFile(JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }));
      const waiting = await queueHead(waitingDir);
      if (waiting.length >= maxQueuedJobs) return null;
      const sequenceFile = path.join(waitingDir, 'queue-sequence');
      const prior = await readJson(sequenceFile);
      const sequence = Number.isSafeInteger(prior?.sequence) && prior.sequence > 0 ? prior.sequence + 1 : 1;
      await fs.writeFile(sequenceFile, JSON.stringify({ sequence }), { mode: 0o600 });
      const file = path.join(waitingDir, `${String(sequence).padStart(16, '0')}-${token}.json`);
      await fs.writeFile(file, JSON.stringify({ token, pid: process.pid, createdAt: Date.now(), sequence }), { flag: 'wx', mode: 0o600 });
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

/** FIFO queue for all jobs that use temporary disk or heavy media resources. */
export async function withResourceJob(task, label = 'media', options = {}) {
  if (typeof task !== 'function') throw new TypeError('Task resource harus berupa fungsi.');
  const { maxQueuedJobs, minFreeDiskBytes } = getResourceLimits();
  const paths = queuePaths();
  const token = randomUUID();
  const waitingFile = await reserveInCallOrder(async () => { await ensureDirs(paths); return reserveWaitingFile(paths.waitingDir, maxQueuedJobs, token); });
  if (!waitingFile) throw new Error(`Server sedang sibuk; antrean media penuh. Maksimal ${maxQueuedJobs} job menunggu. Coba lagi setelah ada yang selesai.`);
  let lock = null, notified = false;
  const tellQueued = async (details) => {
    if (notified) return;
    notified = true;
    await notifyQueued(options.onQueued, details);
  };
  try {
    while (!lock) {
      const waiting = await queueHead(paths.waitingDir);
      const index = waiting.findIndex((row) => row.name === path.basename(waitingFile));
      if (index < 0) throw new Error('Antrean media terputus; kirim ulang permintaan.');
      const activeLock = path.join(paths.lockDir, '0.lock');
      const active = await fs.access(activeLock).then(() => true, () => false);
      if (index > 0 || active) await tellQueued({ label, position: index + (active ? 2 : 1), reason: 'busy' });
      if (index === 0 && !active) {
        const freeBytes = await (options.diskFreeBytesProvider || getFreeDiskBytes)();
        if (freeBytes < minFreeDiskBytes) {
          await tellQueued({ label, position: 1, reason: 'disk', freeBytes, minFreeDiskBytes });
          await sleep(1000);
          continue;
        }
        lock = await acquireLock(token, paths.lockDir);
        if (lock) await fs.unlink(waitingFile).catch(() => {});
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
