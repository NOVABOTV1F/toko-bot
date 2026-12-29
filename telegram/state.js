import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const stateFile = () => path.resolve(process.env.TELEGRAM_STATE_PATH || 'data/telegram-state.json');
let state = { groups: {} };
let ready;
let writes = Promise.resolve();
async function load() {
  if (!ready) ready = (async () => {
    try {
      const parsed = JSON.parse(await fs.readFile(stateFile(), 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.groups && typeof parsed.groups === 'object') state = parsed;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  })();
  await ready;
  return state;
}
async function save() {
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
