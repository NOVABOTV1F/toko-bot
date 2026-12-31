import test from 'node:test';
import assert from 'node:assert/strict';
import { startPrivateTelegramPolling, getPrivateTelegramPoller } from './private-agent.js';
import { resetPollerRegistry } from './poller-registry.js';

const TOKEN = '123456789:AAOwnerPOLLtokenValueSECRET';
const OWNER = '900000001';

function fakeTelegram({ onCall } = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const method = String(url).replace(/.*\/bot[^/]*\//, '').split('?')[0];
    const payload = init.body ? JSON.parse(init.body) : Object.fromEntries(new URL(url).searchParams);
    calls.push({ method, payload, url: String(url) });
    onCall?.(method, payload, calls);
    if (method === 'getMe') return reply({ ok: true, result: { username: 'AccountStoreID_bot' } });
    if (method === 'deleteWebhook') return reply({ ok: true, result: true });
    if (method === 'getUpdates') return reply({ ok: true, result: [] });
    if (method === 'sendMessage') return reply({ ok: true, result: { message_id: 5 } });
    return reply({ ok: true, result: {} });
  };
  const reply = body => ({ ok: body.ok, status: 200, json: async () => body });
  return { impl, calls };
}

test('poller owner memakai loop tahan jaringan dan tidak pernah menulis token ke log', async () => {
  resetPollerRegistry();
  const logs = [];
  const logger = { info: m => logs.push(String(m)), warn: m => logs.push(String(m)), error: m => logs.push(String(m)), log: m => logs.push(String(m)) };
  let getUpdatesCount = 0;
  const fake = fakeTelegram({
    onCall: method => { if (method === 'getUpdates') getUpdatesCount += 1; },
  });
  // Setelah dua getUpdates, matikan lewat sinyal HTTP 401 agar loop berhenti deterministik.
  const impl = async (url, init) => {
    const method = String(url).replace(/.*\/bot[^/]*\//, '');
    if (method === 'getUpdates' && getUpdatesCount >= 2) {
      getUpdatesCount += 1;
      return { ok: false, status: 401, json: async () => ({ ok: false, error_code: 401, description: 'Unauthorized' }) };
    }
    return fake.impl(url, init);
  };
  const stats = await startPrivateTelegramPolling({
    env: {
      TELEGRAM_OWNER_BOT_TOKEN: TOKEN,
      OWNER_CHAT_ID: OWNER,
      POLLER_STATUS_ENABLED: '0',
      TELEGRAM_POLL_HEARTBEAT_MS: '3600000',
      TELEGRAM_POLL_EXIT_ON_AUTH_FAILURE: '1',
    },
    fetchImpl: impl,
    logger,
  });
  const methods = fake.calls.map(c => c.method);
  assert.deepEqual(methods.slice(0, 4), ['getMe', 'deleteWebhook', 'getUpdates', 'getUpdates']);
  assert.equal(fake.calls[2].payload.timeout, 25, 'long-poll diturunkan ke 25 detik');
  assert.ok(stats.totalFailures >= 0);
  assert.equal(stats.lastHttpStatus, 401);
  const text = logs.join('\n');
  assert.ok(!text.includes(TOKEN), 'token tidak boleh muncul di log');
  assert.match(text, /token ditolak Telegram \(HTTP 401\)/);
});

test('default owner poller: 401 tidak membuat proses keluar, poller dihentikan eksternal', async () => {
  resetPollerRegistry();
  const logs = [];
  const logger = { info: m => logs.push(String(m)), warn: m => logs.push(String(m)), error: m => logs.push(String(m)), log: m => logs.push(String(m)) };
  let rejects = 0;
  const impl = async (url, init = {}) => {
    const method = String(url).replace(/.*\/bot[^/]*\//, '');
    if (method === 'getMe') return { ok: true, status: 200, json: async () => ({ ok: true, result: { username: 'AccountStoreID_bot' } }) };
    if (method === 'deleteWebhook') return { ok: true, status: 200, json: async () => ({ ok: true, result: true }) };
    if (method === 'getUpdates') {
      rejects += 1;
      if (rejects >= 3) getPrivateTelegramPoller().stop().catch(() => {});
      return { ok: false, status: 401, json: async () => ({ ok: false, error_code: 401, description: 'Unauthorized' }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  const stats = await startPrivateTelegramPolling({
    env: {
      TELEGRAM_OWNER_BOT_TOKEN: TOKEN,
      OWNER_CHAT_ID: OWNER,
      POLLER_STATUS_ENABLED: '0',
      TELEGRAM_POLL_FATAL_RETRY_MS: '5000',
      TELEGRAM_POLL_HEARTBEAT_MS: '3600000',
    },
    fetchImpl: impl,
    logger,
  });
  assert.equal(rejects, 3, 'poller tetap mencoba walau token ditolak');
  assert.equal(stats.authRejects, 3);
  assert.equal(stats.running, false, 'berhenti hanya karena dihentikan eksternal');
  const text = logs.join('\n');
  assert.ok(!text.includes(TOKEN), 'token tetap tidak boleh muncul di log');
  assert.match(text, /Coba ulang tiap 5s/);
});

test('update owner diteruskan ke agent dan offset naik', async () => {
  resetPollerRegistry();
  const updates = [
    { update_id: 101, message: { message_id: 1, chat: { id: Number(OWNER), type: 'private' }, from: { id: Number(OWNER) }, text: '/ping' } },
  ];
  let polls = 0;
  const calls = [];
  const impl = async (url, init = {}) => {
    const method = String(url).replace(/.*\/bot[^/]*\//, '');
    const payload = init.body ? JSON.parse(init.body) : {};
    calls.push({ method, payload });
    if (method === 'getMe') return ok({ username: 'AccountStoreID_bot' });
    if (method === 'deleteWebhook') return ok(true);
    if (method === 'getUpdates') {
      polls += 1;
      const result = polls === 1 ? updates : [];
      if (polls > 2) return { ok: false, status: 401, json: async () => ({ ok: false, error_code: 401 }) };
      return ok(result, payload.offset);
    }
    return ok({ message_id: 7 });
  };
  const ok = (result, offset) => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
  const stats = await startPrivateTelegramPolling({
    env: { TELEGRAM_OWNER_BOT_TOKEN: TOKEN, OWNER_CHAT_ID: OWNER, POLLER_STATUS_ENABLED: '0', TELEGRAM_POLL_HEARTBEAT_MS: '3600000', TELEGRAM_POLL_EXIT_ON_AUTH_FAILURE: '1' },
    fetchImpl: impl,
    logger: { info() {}, warn() {}, error() {}, log() {} },
  });
  assert.equal(stats.updateCount, 1);
  assert.equal(stats.offset, 102);
  const sent = calls.find(c => c.method === 'sendMessage');
  assert.ok(sent, 'bot owner membalas pesan');
  assert.match(String(sent.payload.text), /ONLINE|ping/i);
});

test('token owner yang tidak valid dihentikan sebelum polling dengan pesan aman', async () => {
  resetPollerRegistry();
  await assert.rejects(
    () => startPrivateTelegramPolling({ env: { TELEGRAM_OWNER_BOT_TOKEN: '', OWNER_CHAT_ID: OWNER, POLLER_STATUS_ENABLED: '0' }, fetchImpl: async () => { throw new Error('tidak boleh dipanggil'); }, logger: { info() {}, warn() {}, error() {}, log() {} } }),
    /TELEGRAM_OWNER_BOT_TOKEN dan OWNER_CHAT_ID wajib diisi/,
  );
});
