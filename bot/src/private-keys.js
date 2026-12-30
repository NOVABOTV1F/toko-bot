import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const SPECS = {
  naze: { env: 'NAZE_API_KEY', prefix: 'nz_live_', label: 'NaZe' },
  dkey: { env: 'DKEY_API_KEY', prefixes: ['dkeysk-bansos-', 'sk-bansos-'], label: 'DKEY legacy' },
};
const AI_PROVIDERS = [
  { number: 1, code: 'v1', id: 'gemini', label: 'Gemini', envPrefix: 'AI_GEMINI_KEY_', activeEnv: 'AI_GEMINI_ACTIVE_SLOT' },
  { number: 2, code: 'v2', id: 'groq', label: 'Groq', envPrefix: 'AI_GROQ_KEY_', activeEnv: 'AI_GROQ_ACTIVE_SLOT' },
  { number: 3, code: 'v3', id: 'openrouter', label: 'OpenRouter', envPrefix: 'AI_OPENROUTER_KEY_', activeEnv: 'AI_OPENROUTER_ACTIVE_SLOT' },
];
export const MAX_AI_KEY_SLOTS = 3;
const locks = new Map();

export function keySpec(provider) { return SPECS[String(provider || '').toLowerCase()] || null; }
export function aiProviderSpec(provider) {
  const value = String(provider ?? '').toLowerCase();
  return AI_PROVIDERS.find(item => String(item.number) === value || item.code === value || item.id === value) || null;
}
export function aiKeySpec(provider, slot) {
  const spec = aiProviderSpec(provider);
  const n = Number(slot);
  if (!spec || !Number.isInteger(n) || n < 1 || n > MAX_AI_KEY_SLOTS) return null;
  return { ...spec, slot: n, slotId: `${spec.code}-${n}`, env: `${spec.envPrefix}${n}` };
}
export function validatePrivateKey(provider, value) {
  const spec = keySpec(provider);
  if (!spec) return 'Provider tidak dikenal.';
  const key = String(value || '').trim();
  if (key.length < 16 || key.length > 512 || /\s/.test(key) || /[\u0000-\u001f\u007f]/.test(key)) return 'Format key tidak valid.';
  const prefixes = spec.prefixes || [spec.prefix];
  if (!prefixes.some(prefix => key.startsWith(prefix))) return `Format prefix ${prefixes.join(' atau ')} tidak cocok.`;
  return null;
}
export function validateAIKey(provider, slot, value) {
  const spec = aiKeySpec(provider, slot);
  if (!spec) return `Provider atau slot tidak valid. Gunakan provider v1–v3 (atau 1–3) dan slot 1–${MAX_AI_KEY_SLOTS}.`;
  const key = String(value || '').trim();
  if (key.length < 16 || key.length > 512 || /\s/.test(key) || /[\u0000-\u001f\u007f]/.test(key)) return 'Format key tidak valid.';
  return null;
}

async function writeEnvValue(name, value, envPath) {
  const target = path.resolve(envPath);
  const prior = locks.get(target) || Promise.resolve();
  let unlock;
  const current = new Promise(resolve => { unlock = resolve; });
  const queued = prior.then(() => current);
  locks.set(target, queued);
  await prior;
  try {
    let mode = 0o600;
    let content = '';
    try {
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('File .env bukan berkas biasa; key tidak disimpan.');
      mode = stat.mode & 0o777;
      content = await fs.readFile(target, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    const lines = content.split(/\r?\n/);
    const assignment = `${name}=${value}`;
    let found = false;
    const rewritten = lines.map(line => {
      if (new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(line)) {
        if (found) return null;
        found = true;
        return assignment;
      }
      return line;
    }).filter(line => line !== null);
    if (!found) {
      while (rewritten.length && rewritten.at(-1) === '') rewritten.pop();
      rewritten.push(assignment);
    }
    const output = `${rewritten.join('\n').replace(/\n*$/, '\n')}`;
    const dir = path.dirname(target);
    const temp = path.join(dir, `.env.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temp, output, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await fs.chmod(temp, Math.min(mode, 0o600));
      await fs.rename(temp, target);
      await fs.chmod(target, 0o600);
    } catch (e) {
      await fs.unlink(temp).catch(() => {});
      throw e;
    }
  } finally {
    unlock();
    if (locks.get(target) === queued) locks.delete(target);
  }
}

export async function storePrivateKey(provider, value, envPath = path.resolve(process.cwd(), '.env')) {
  const spec = keySpec(provider);
  const error = validatePrivateKey(provider, value);
  if (error) throw new Error(error);
  const key = String(value).trim();
  await writeEnvValue(spec.env, key, envPath);
  process.env[spec.env] = key;
  return { env: spec.env, label: spec.label };
}
export async function storeAIKey(provider, slot, value, envPath = path.resolve(process.cwd(), '.env')) {
  const spec = aiKeySpec(provider, slot);
  const error = validateAIKey(provider, slot, value);
  if (error || !spec) throw new Error(error || 'Provider atau slot tidak valid.');
  const key = String(value).trim();
  await writeEnvValue(spec.env, key, envPath);
  process.env[spec.env] = key;
  if (!process.env[spec.activeEnv]) {
    await writeEnvValue(spec.activeEnv, String(spec.slot), envPath);
    process.env[spec.activeEnv] = String(spec.slot);
  }
  return { env: spec.env, provider: spec.label, slot: spec.slot };
}
export async function setActiveAIKey(provider, slot, envPath = path.resolve(process.cwd(), '.env')) {
  const spec = aiKeySpec(provider, slot);
  if (!spec) throw new Error(`Provider atau slot tidak valid. Gunakan provider v1–v3 (atau 1–3) dan slot 1–${MAX_AI_KEY_SLOTS}.`);
  if (!process.env[spec.env]) throw new Error(`Key untuk provider ${spec.label}, slot ${spec.slot} belum tersedia.`);
  await writeEnvValue(spec.activeEnv, String(spec.slot), envPath);
  process.env[spec.activeEnv] = String(spec.slot);
  return { provider: spec.label, slot: spec.slot };
}

export async function setDefaultAIProvider(provider, envPath = path.resolve(process.cwd(), '.env')) {
  const value = String(provider ?? '').toLowerCase();
  const spec = value === 'auto' ? null : aiProviderSpec(value);
  if (value !== 'auto' && !spec) throw new Error('Provider tidak valid. Pilih auto, v1 (Gemini), v2 (Groq), v3 (OpenRouter), atau nomor 1–3.');
  if (spec) {
    const activeSlot = Number(process.env[spec.activeEnv]) || 1;
    if (!process.env[`${spec.envPrefix}${activeSlot}`]) throw new Error(`Belum ada key aktif untuk ${spec.label}.`);
  }
  const selected = spec?.id || 'auto';
  await writeEnvValue('DEFAULT_AI_PROVIDER', selected, envPath);
  process.env.DEFAULT_AI_PROVIDER = selected;
  return { id: selected, label: spec?.label || 'Otomatis' };
}

export function listAIKeySlots(env = process.env) {
  return AI_PROVIDERS.map(provider => {
    const activeSlot = Number(env[provider.activeEnv]) || 1;
    return {
      number: provider.number,
      code: provider.code,
      id: provider.id,
      label: provider.label,
      activeSlot,
      slots: Array.from({ length: MAX_AI_KEY_SLOTS }, (_, index) => {
        const slot = index + 1;
        const value = env[`${provider.envPrefix}${slot}`] || '';
        return { slot, slotId: `${provider.code}-${slot}`, env: `${provider.envPrefix}${slot}`, configured: Boolean(value), active: slot === activeSlot, masked: maskKey(value) };
      }),
    };
  });
}
export function maskKey(value) {
  const s = String(value || '');
  if (!s) return 'belum disetel';
  if (s.length <= 8) return '••••';
  return `${s.slice(0, 4)}••••••••${s.slice(-4)}`;
}
