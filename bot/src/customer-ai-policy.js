import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAX_DAILY_LIMIT = 20;
const DEFAULT_DAILY_LIMIT = 5;
const DEFAULT_ENABLED = true;
function policyDir(root = PROJECT_ROOT) { return path.join(root, 'data', 'customer-ai'); }
function dataFile(root) { return path.join(policyDir(root), 'usage.json'); }
function keyFile(root) { return path.join(policyDir(root), 'identity.key'); }
function lockFile(root) { return path.join(policyDir(root), 'usage.lock'); }
function dayKey(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const row = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${row.year}-${row.month}-${row.day}`;
}
function normalizeLimit(value, fallback = DEFAULT_DAILY_LIMIT) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_DAILY_LIMIT ? n : fallback;
}
export function customerAISettingsFromEnv(env = process.env) {
  const enabledValue = String(env.CUSTOMER_AI_ENABLED ?? '').trim().toLowerCase();
  return {
    enabled: enabledValue === '' ? DEFAULT_ENABLED : !['0', 'false', 'off', 'no'].includes(enabledValue),
    dailyLimit: normalizeLimit(env.CUSTOMER_AI_DAILY_LIMIT, DEFAULT_DAILY_LIMIT),
  };
}
async function ensurePolicyDir(root) {
  const rootStat = await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Project root harus folder biasa.');
  let current = root;
  for (const part of ['data', 'customer-ai']) {
    current = path.join(current, part);
    try { await fs.mkdir(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Folder AI pelanggan harus direktori biasa, bukan symlink.');
    await fs.chmod(current, 0o700);
  }
  return current;
}
async function readJson(file, fallback) {
  try { const stat = await fs.lstat(file); if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('File AI pelanggan bukan file biasa.'); return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error('Data batas AI pelanggan tidak dapat dibaca; akses ditolak demi keamanan.'); }
}
async function atomicWrite(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, file);
    await fs.chmod(file, 0o600);
  } catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
}
async function getSecretKey(root) {
  await ensurePolicyDir(root);
  const file = keyFile(root);
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Kunci anonimisasi bukan file biasa.');
    const key = await fs.readFile(file);
    if (key.length !== 32) throw new Error('Kunci anonimisasi rusak; akses ditolak.');
    await fs.chmod(file, 0o600);
    return key;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const key = randomBytes(32);
    try { await fs.writeFile(file, key, { flag: 'wx', mode: 0o600 }); }
    catch (writeError) { if (writeError.code === 'EEXIST') return getSecretKey(root); throw writeError; }
    return key;
  }
}
function userDigest(id, key) {
  const value = String(id || '').trim();
  if (!value || value.length > 180) throw new Error('ID pengguna tidak valid.');
  return createHmac('sha256', key).update(value).digest('hex');
}
async function acquire(root) {
  await ensurePolicyDir(root);
  try {
    const handle = await fs.open(lockFile(root), 'wx', 0o600);
    return async () => { await handle.close().catch(() => {}); await fs.unlink(lockFile(root)).catch(() => {}); };
  } catch (error) { if (error.code === 'EEXIST') throw new Error('Batas AI sedang diperbarui; coba sebentar lagi.'); throw error; }
}
export async function getCustomerAISettings({ env = process.env, root = PROJECT_ROOT } = {}) {
  await ensurePolicyDir(root);
  const defaults = customerAISettingsFromEnv(env);
  const data = await readJson(dataFile(root), { settings: null, usage: {} });
  const saved = data.settings && typeof data.settings === 'object' ? data.settings : {};
  return {
    enabled: typeof saved.enabled === 'boolean' ? saved.enabled : defaults.enabled,
    dailyLimit: normalizeLimit(saved.dailyLimit, defaults.dailyLimit),
  };
}
export async function updateCustomerAISettings(changes, { env = process.env, root = PROJECT_ROOT } = {}) {
  const release = await acquire(root);
  try {
    const data = await readJson(dataFile(root), { settings: null, usage: {} });
    const defaults = customerAISettingsFromEnv(env);
    const settings = {
      enabled: typeof data.settings?.enabled === 'boolean' ? data.settings.enabled : defaults.enabled,
      dailyLimit: normalizeLimit(data.settings?.dailyLimit, defaults.dailyLimit),
    };
    if (typeof changes.enabled === 'boolean') settings.enabled = changes.enabled;
    if (changes.dailyLimit !== undefined) {
      const n = Number(changes.dailyLimit);
      if (!Number.isInteger(n) || n < 1 || n > MAX_DAILY_LIMIT) throw new Error(`Limit harian harus angka 1–${MAX_DAILY_LIMIT}.`);
      settings.dailyLimit = n;
    }
    data.settings = settings;
    data.usage = data.usage && typeof data.usage === 'object' ? data.usage : {};
    await atomicWrite(dataFile(root), data);
    return settings;
  } finally { await release(); }
}
export async function consumeCustomerAIRequest(userId, { env = process.env, root = PROJECT_ROOT, now = new Date() } = {}) {
  const release = await acquire(root);
  try {
    const defaults = customerAISettingsFromEnv(env);
    const data = await readJson(dataFile(root), { settings: null, usage: {} });
    const saved = data.settings && typeof data.settings === 'object' ? data.settings : {};
    const settings = {
      enabled: typeof saved.enabled === 'boolean' ? saved.enabled : defaults.enabled,
      dailyLimit: normalizeLimit(saved.dailyLimit, defaults.dailyLimit),
    };
    if (!settings.enabled) return { allowed: false, reason: 'disabled', settings };
    const key = await getSecretKey(root);
    const digest = userDigest(userId, key);
    const day = dayKey(now);
    const usage = data.usage?.day === day && data.usage?.counts && typeof data.usage.counts === 'object' ? data.usage.counts : {};
    const used = Math.max(0, Number(usage[digest]) || 0);
    if (used >= settings.dailyLimit) return { allowed: false, reason: 'limit', used, limit: settings.dailyLimit, settings };
    usage[digest] = used + 1;
    data.settings = saved;
    data.usage = { day, counts: usage };
    await atomicWrite(dataFile(root), data);
    return { allowed: true, used: used + 1, limit: settings.dailyLimit, settings };
  } finally { await release(); }
}
