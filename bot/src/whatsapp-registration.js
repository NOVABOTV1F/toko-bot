import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function registryFile(root = PROJECT_ROOT) {
  return path.join(path.resolve(root), 'data', 'wa-media-registry.json');
}
function normalizeNumber(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return /^\d{7,20}$/.test(digits) ? digits : '';
}
function userHash(secret, digits) {
  return createHmac('sha256', Buffer.from(secret, 'hex')).update(`wa-media:${digits}`).digest('hex');
}
async function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}
async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function acquireLock(file) {
  const lockFile = `${file}.lock`;
  const token = randomUUID();
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const handle = await fs.open(lockFile, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }));
      await handle.close();
      return async () => {
        const current = await readJson(lockFile).catch(() => null);
        if (current?.token === token) await fs.unlink(lockFile).catch(() => {});
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const current = await readJson(lockFile).catch(() => null);
      if (Date.now() - Number(current?.createdAt || 0) > 30_000 && !(await isProcessAlive(Number(current?.pid)))) {
        await fs.unlink(lockFile).catch(() => {});
      }
      await delay(15 + Math.floor(Math.random() * 20));
    }
  }
  throw new Error('Data registrasi WhatsApp sedang dipakai; coba lagi sebentar.');
}
function normalizeRegistry(raw) {
  if (!raw) return { version: 1, secret: randomBytes(32).toString('hex'), users: [], audit: [] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Registry media WhatsApp rusak; akses media ditolak sampai data dipulihkan.');
  if (!/^[a-f0-9]{64}$/i.test(String(raw.secret || '')) || !Array.isArray(raw.users) || !Array.isArray(raw.audit)) {
    throw new Error('Registry media WhatsApp tidak valid; akses media ditolak sampai data dipulihkan.');
  }
  return { version: 1, secret: String(raw.secret).toLowerCase(), users: raw.users, audit: raw.audit };
}
async function writeAtomic(file, value) {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(value), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await fs.rename(temp, file);
    await fs.chmod(file, 0o600);
  } catch (error) {
    await fs.unlink(temp).catch(() => {});
    throw error;
  }
}
async function withRegistry(fn, { root = PROJECT_ROOT, write = false } = {}) {
  const file = registryFile(root);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const release = await acquireLock(file);
  try {
    const registry = normalizeRegistry(await readJson(file));
    const result = await fn(registry);
    if (write) await writeAtomic(file, registry);
    return structuredClone(result);
  } finally {
    await release();
  }
}

export async function registerWhatsAppMediaUser(number, { root = PROJECT_ROOT, now = new Date().toISOString() } = {}) {
  const digits = normalizeNumber(number);
  if (!digits) throw new Error('Nomor WhatsApp tidak valid untuk registrasi.');
  return withRegistry(registry => {
    const hash = userHash(registry.secret, digits);
    let user = registry.users.find(row => row.id === hash);
    const created = !user;
    if (!user) {
      user = { id: hash, status: 'active', registeredAt: now, updatedAt: now };
      registry.users.push(user);
      registry.audit.push({ action: 'register', userId: hash, createdAt: now });
      registry.audit = registry.audit.slice(-200);
    }
    return { created, id: hash.slice(0, 16), status: user.status };
  }, { root, write: true });
}

export async function isWhatsAppMediaUserActive(number, { root = PROJECT_ROOT } = {}) {
  const digits = normalizeNumber(number);
  if (!digits) return false;
  return withRegistry(registry => registry.users.some(row => row.id === userHash(registry.secret, digits) && row.status === 'active'), { root });
}

export async function listWhatsAppMediaUsers({ root = PROJECT_ROOT, limit = 40 } = {}) {
  return withRegistry(registry => ({
    users: registry.users.slice(-Math.max(1, Math.min(100, Number(limit) || 40))).reverse().map(user => ({
      id: String(user.id).slice(0, 16), status: user.status === 'revoked' ? 'revoked' : 'active', registeredAt: user.registeredAt,
    })),
    audit: registry.audit.slice(-20).reverse().map(row => ({ action: row.action, userId: String(row.userId || '').slice(0, 16), createdAt: row.createdAt })),
  }), { root });
}

export async function setWhatsAppMediaUserStatus(id, status, actorId, { env = process.env, root = PROJECT_ROOT, now = new Date().toISOString() } = {}) {
  if (!env.OWNER_CHAT_ID || String(actorId) !== String(env.OWNER_CHAT_ID)) throw new Error('Akses owner ditolak.');
  if (!['active', 'revoked'].includes(status)) throw new Error('Status akses tidak valid.');
  const prefix = String(id || '').trim().toLowerCase();
  if (!/^[a-f0-9]{16,64}$/.test(prefix)) throw new Error('ID user tidak valid; gunakan ID dari /wa-users.');
  return withRegistry(registry => {
    const matches = registry.users.filter(row => row.id.startsWith(prefix));
    if (!matches.length) throw new Error('ID user tidak ditemukan.');
    if (matches.length > 1) throw new Error('ID user ambigu; gunakan ID lengkap yang tercatat.');
    const user = matches[0];
    const changed = user.status !== status;
    if (changed) {
      user.status = status;
      user.updatedAt = now;
      registry.audit.push({ action: status === 'revoked' ? 'revoke' : 'restore', userId: user.id, createdAt: now });
      registry.audit = registry.audit.slice(-200);
    }
    return { id: user.id.slice(0, 16), status: user.status, changed };
  }, { root, write: true });
}
