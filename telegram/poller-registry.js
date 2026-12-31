import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Registry poller dalam proses + berkas status silau-proses supaya owner bisa
// melihat penyebab kegagalan polling tanpa membaca log mentah atau token.
const pollers = new Map();

export function registerPoller(poller) {
  if (poller?.name) pollers.set(poller.name, poller);
  return poller;
}
export function unregisterPoller(name) {
  pollers.delete(String(name || ''));
}
export function resetPollerRegistry() {
  pollers.clear();
}

const safeText = (value, max = 120) => String(value ?? '').replace(/[^\w .:()/@+-]/g, '').slice(0, max);
const safeCode = value => /^[A-Z0-9_]{2,48}$/.test(String(value || '')) ? String(value) : '';

export function sanitizePollerStats(stats = {}) {
  return {
    name: safeText(stats.name || 'telegram', 40),
    running: Boolean(stats.running),
    pid: Number(process.pid) || 0,
    pollTimeoutSec: Number(stats.settings?.timeoutSec ?? 0),
    okPolls: Number(stats.okPolls) || 0,
    emptyPolls: Number(stats.emptyPolls) || 0,
    updateCount: Number(stats.updateCount) || 0,
    handlerErrors: Number(stats.handlerErrors) || 0,
    consecutiveFailures: Number(stats.consecutiveFailures) || 0,
    totalFailures: Number(stats.totalFailures) || 0,
    lastErrorKind: safeText(stats.lastErrorKind || '', 40),
    lastErrorCode: safeCode(stats.lastErrorCode),
    lastHttpStatus: Number(stats.lastHttpStatus) || 0,
    lastTelegramErrorCode: Number(stats.lastTelegramErrorCode) || 0,
    lastSuccessAt: /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(String(stats.lastSuccessAt || '')) ? stats.lastSuccessAt : null,
    verifiedUsername: safeText(stats.verifiedUsername || '', 64),
    shortPollMode: Boolean(stats.shortPollMode),
    offset: Number(stats.offset) || 0,
    startedAt: /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(String(stats.startedAt || '')) ? stats.startedAt : null,
    updatedAt: new Date().toISOString(),
  };
}

export function listPollerStats() {
  return [...pollers.values()].map(poller => sanitizePollerStats({ ...poller.getStats?.(), settings: poller.settings }));
}

export const pollerStatusDir = (env = process.env) => path.resolve(env.POLLER_STATUS_DIR || 'data/telegram-poller-status');

export async function writePollerStatus(poller, { env = process.env, fsImpl = fs } = {}) {
  const dir = pollerStatusDir(env);
  const file = path.join(dir, `${String(poller.name || 'telegram').replace(/[^\w-]/g, '')}.json`);
  const payload = sanitizePollerStats({ ...poller.getStats?.(), settings: poller.settings });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fsImpl.mkdir(dir, { recursive: true, mode: 0o700 });
    await fsImpl.writeFile(temporary, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
    await fsImpl.rename(temporary, file);
    return payload;
  } catch (error) {
    await fsImpl.unlink(temporary).catch(() => {});
    return { error: error?.code || 'status-write-failed' };
  }
}

export async function readPollerStatus({ env = process.env, fsImpl = fs } = {}) {
  const dir = pollerStatusDir(env);
  let names = [];
  try {
    names = (await fsImpl.readdir(dir)).filter(name => name.endsWith('.json'));
  } catch {
    return [];
  }
  const rows = [];
  for (const name of names) {
    try {
      const parsed = JSON.parse(await fsImpl.readFile(path.join(dir, name), 'utf8'));
      if (parsed && typeof parsed === 'object') rows.push(sanitizePollerStats(parsed));
    } catch { /* abaikan berkas rusak, jangan pernah tampilkan isinya */ }
  }
  return rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// Menulis heartbeat status berkala + saat error, tanpa menahan proses berhenti.
export function startPollerStatusWriter(poller, { env = process.env, intervalMs = 15000, timers = { setInterval, clearInterval }, fsImpl = fs, logger = console } = {}) {
  if (/^(0|false|no)$/i.test(String(env.POLLER_STATUS_ENABLED ?? '1'))) {
    return { refresh: async () => {}, stop: async () => {} };
  }
  let lastWritten = '';
  const write = async () => {
    const stats = sanitizePollerStats({ ...poller.getStats?.(), settings: poller.settings });
    const signature = `${stats.running}|${stats.okPolls}|${stats.totalFailures}|${stats.lastErrorKind}|${stats.offset}`;
    if (signature === lastWritten && stats.running) return;
    lastWritten = signature;
    await writePollerStatus(poller, { env, fsImpl });
  };
  write().catch(() => {});
  const timer = timers.setInterval(() => { write().catch(() => {}); }, Math.max(3000, Number(intervalMs) || 15000));
  timer.unref?.();
  return {
    refresh: write,
    async stop() {
      timers.clearInterval(timer);
      await write().catch(() => {});
    },
  };
}
