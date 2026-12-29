import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const stateFile = () => path.resolve(process.env.TELEGRAM_STATE_PATH || 'data/telegram-state.json');
let state = { groups: {}, memories: {}, research: {} };
let ready;
let writes = Promise.resolve();
async function load() {
  if (!ready) ready = (async () => {
    try {
      const parsed = JSON.parse(await fs.readFile(stateFile(), 'utf8'));
      if (parsed && typeof parsed === 'object') state = {
        groups: parsed.groups && typeof parsed.groups === 'object' ? parsed.groups : {},
        memories: parsed.memories && typeof parsed.memories === 'object' ? parsed.memories : {},
        research: parsed.research && typeof parsed.research === 'object' ? parsed.research : {},
      };
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  })();
  await ready;
  return state;
}
async function save() {
  await load();
  const file = stateFile();
  writes = writes.then(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await fs.rename(temp, file);
      await fs.chmod(file, 0o600);
    } catch (error) { await fs.unlink(temp).catch(() => {}); throw error; }
  });
  return writes;
}
export async function getTelegramGroup(chatId) {
  const data = await load();
  return { ...(data.groups[String(chatId)] || {}) };
}
export async function setTelegramGroup(chatId, patch) {
  const data = await load();
  const id = String(chatId);
  data.groups[id] = { ...(data.groups[id] || {}), ...patch, updatedAt: new Date().toISOString() };
  await save();
  return { ...data.groups[id] };
}
export async function listTelegramGroups() {
  const data = await load();
  return Object.entries(data.groups).map(([id, value]) => ({ id, ...value }));
}
function compactRows(rows) {
  return rows.slice(-6).map((item) => ({
    role: item.role === 'assistant' ? 'assistant' : 'user',
    content: String(item.content || '').replace(/\s+/g, ' ').trim().slice(0, 800),
    at: String(item.at || new Date().toISOString()),
  }));
}
export async function getTelegramMemory(chatId) {
  const data = await load();
  const memory = data.memories[String(chatId)] || {};
  const rows = Array.isArray(memory.rows) ? compactRows(memory.rows) : [];
  return { rows, summary: String(memory.summary || ''), updatedAt: memory.updatedAt || null };
}
export async function setTelegramMemory(chatId, rows) {
  const data = await load(); const id = String(chatId); const compact = compactRows(rows);
  const summary = compact.slice(-4).map((item) => `${item.role === 'user' ? 'U' : 'AI'}: ${item.content}`).join('\n').slice(-1400);
  data.memories[id] = { rows: compact, summary, updatedAt: new Date().toISOString() };
  await save();
  return { rows: compact, summary, updatedAt: data.memories[id].updatedAt };
}
export async function saveTelegramResearch(chatId, record) {
  const data = await load(); const id = String(chatId); const rows = Array.isArray(data.research[id]) ? data.research[id] : [];
  const next = {
    query: String(record.query || '').replace(/\s+/g, ' ').trim().slice(0, 400),
    startedAt: String(record.startedAt || ''), completedAt: String(record.completedAt || ''),
    elapsedMs: Math.max(0, Math.round(Number(record.elapsedMs) || 0)),
    details: String(record.details || '').trim().slice(0, 8000),
  };
  rows.push(next); data.research[id] = rows.slice(-20); await save(); return next;
}
export async function getTelegramResearch(chatId) {
  const data = await load(); const rows = data.research[String(chatId)] || [];
  return rows.length ? { ...rows.at(-1) } : null;
}
export async function clearTelegramMemory(chatId) {
  const data = await load(); const id = String(chatId);
  delete data.memories[id]; delete data.research[id]; await save();
  return true;
}
