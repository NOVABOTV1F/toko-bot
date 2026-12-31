import test from 'node:test';
import assert from 'node:assert/strict';
import { startStoreTelegramPolling, getStoreTelegramPoller } from './store-agent.js';
import { resetPollerRegistry } from './poller-registry.js';

const TOKEN = '987654321:AAStorePOLLtokenValueSECRET';

const okBody = result => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });

test('poller store memakai long-poll pendek, memproses menu, dan menyembunyikan token', async () => {
  resetPollerRegistry();
  const logs = [];
  const logger = { info: m => logs.push(String(m)), warn: m => logs.push(String(m)), error: m => logs.push(String(m)), log: m => logs.push(String(m)) };
  const calls = [];
  let polls = 0;
  const impl = async (url, init = {}) => {
    const method = String(url).replace(/.*\/bot[^/]*\//, '').split('?')[0];
    const payload = init.body ? JSON.parse(init.body) : {};
    calls.push({ method, payload });
    if (method === 'getMe') return okBody({ username: 'NILADIGITAL_bot' });
    if (method === 'deleteWebhook') return okBody(true);
    if (method === 'getUpdates') {
      polls += 1;
      if (polls === 1) return okBody([{ update_id: 500, message: { message_id: 9, chat: { id: 410000001, type: 'private' }, from: { id: 410000001 }, text: '/start' } }]);
      if (polls > 2) return { ok: false, status: 401, json: async () => ({ ok: false, error_code: 401 }) };
      return okBody([]);
    }
    return okBody({ message_id: 11 });
  };
  const stats = await startStoreTelegramPolling({
    env: { TELEGRAM_STORE_BOT_TOKEN: TOKEN, OWNER_CHAT_ID: '900000001', POLLER_STATUS_ENABLED: '0', TELEGRAM_STORE_DATA_DIR: `${process.env.TMPDIR || '/tmp'}/toko-store-poller-${Date.now()}`, TELEGRAM_POLL_HEARTBEAT_MS: '3600000', TELEGRAM_POLL_EXIT_ON_AUTH_FAILURE: '1' },
    fetchImpl: impl,
    logger,
  });
  const methods = calls.map(c => c.method);
  assert.deepEqual(methods.slice(0, 3), ['getMe', 'deleteWebhook', 'getUpdates']);
  assert.equal(calls[2].payload.timeout, 25);
  assert.deepEqual(calls[2].payload.allowed_updates, ['message', 'callback_query']);
  assert.equal(stats.updateCount, 1);
  assert.equal(stats.offset, 501);
  assert.equal(stats.verifiedUsername, 'NILADIGITAL_bot');
  const sent = calls.filter(c => c.method === 'sendMessage');
  assert.ok(sent.length >= 1, 'bot toko membalas /start pelanggan');
  const text = logs.join('\n') + JSON.stringify(sent.map(s => String(s.payload.text).slice(0, 60)));
  assert.ok(!text.includes(TOKEN), 'token bot toko tidak boleh muncul di log atau pesan');
  assert.match(logs.join('\n'), /token ditolak Telegram \(HTTP 401\)/);
});

test('error handler toko tidak menghentikan poller dan pesan error disensor', async () => {
  resetPollerRegistry();
  const logs = [];
  const logger = { info: m => logs.push(String(m)), warn: m => logs.push(String(m)), error: m => logs.push(String(m)), log: m => logs.push(String(m)) };
  const seen = [];
  let polls = 0;
  const impl = async (url, init = {}) => {
    const method = String(url).replace(/.*\/bot[^/]*\//, '');
    if (method === 'getUpdates') {
      polls += 1;
      if (polls === 1) return okBody([{ update_id: 601, message: { message_id: 1, chat: { id: 410000002, type: 'private' }, from: { id: 410000002 }, text: '/mulai-macet' } }]);
      if (polls === 2) return okBody([]);
      return { ok: false, status: 401, json: async () => ({ ok: false, error_code: 401 }) };
    }
    if (method === 'getMe') return okBody({ username: 'NILADIGITAL_bot' });
    return okBody(true);
  };
  const stats = await startStoreTelegramPolling({
    env: { TELEGRAM_STORE_BOT_TOKEN: TOKEN, TELEGRAM_STORE_MODE: 'polling', POLLER_STATUS_ENABLED: '0', TELEGRAM_POLL_HEARTBEAT_MS: '3600000' , TELEGRAM_POLL_EXIT_ON_AUTH_FAILURE: '1' },
    fetchImpl: impl,
    logger,
    startedAt: Date.now(),
  });
  assert.equal(stats.updateCount, 1);
  assert.equal(stats.handlerErrors, 0, 'error handler ditangani di dalam onUpdates sehingga loop tidak dianggap gagal');
  assert.ok(polls >= 2, 'poller tetap berjalan setelah update bermasalah');
  assert.ok(!logs.join('\n').includes(TOKEN));
});

test('default: token ditolak tidak menghentikan poller toko dan !menu tetap dijawab', async () => {
  resetPollerRegistry();
  const logs = [];
  const logger = { info: m => logs.push(String(m)), warn: m => logs.push(String(m)), error: m => logs.push(String(m)), log: m => logs.push(String(m)) };
  const calls = [];
  let polls = 0;
  let rejects = 0;
  const okBody = result => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
  const impl = async (url, init = {}) => {
    const method = String(url).replace(/.*\/bot[^/]*\//, '').split('?')[0];
    const payload = init.body ? JSON.parse(init.body) : {};
    calls.push({ method, payload });
    if (method === 'getMe') return okBody({ username: 'NILADIGITAL_bot' });
    if (method === 'deleteWebhook') return okBody(true);
    if (method === 'getUpdates') {
      polls += 1;
      // Update pertama memakai prefix seru; setelah itu token mulai ditolak.
      if (polls === 1) return okBody([{ update_id: 700, message: { message_id: 3, chat: { id: 410000009, type: 'private' }, from: { id: 410000009, first_name: 'Rani' }, text: '!menu' } }]);
      rejects += 1;
      if (rejects >= 3) getStoreTelegramPoller().stop().catch(() => {});
      return { ok: false, status: 401, json: async () => ({ ok: false, error_code: 401 }) };
    }
    return okBody({ message_id: 21 });
  };
  const stats = await startStoreTelegramPolling({
    env: {
      TELEGRAM_STORE_BOT_TOKEN: TOKEN,
      OWNER_CHAT_ID: '900000001',
      POLLER_STATUS_ENABLED: '0',
      TELEGRAM_STORE_DATA_DIR: `${process.env.TMPDIR || '/tmp'}/toko-store-poller-live-${Date.now()}`,
      TELEGRAM_POLL_FATAL_RETRY_MS: '5000',
      TELEGRAM_POLL_HEARTBEAT_MS: '3600000',
    },
    fetchImpl: impl,
    logger,
    startedAt: Date.now(),
  });
  assert.equal(polls, 4, `poller harus tetap mencoba walau 401 (polls=${polls})`);
  assert.equal(stats.authRejects, 3);
  assert.equal(stats.updateCount, 1);
  const menu = calls.find(call => call.method === 'sendMessage' && /Saldo kamu/.test(String(call.payload.text)));
  assert.ok(menu, 'pesan !menu dari pelanggan harus dibalas bot toko');
  assert.match(String(menu.payload.text), /\/menu, !menu, atau \.menu|Saldo kamu/);
  const sentText = JSON.stringify(calls.map(c => c.payload));
  assert.ok(!sentText.includes(TOKEN) && !logs.join('\n').includes(TOKEN), 'token tidak boleh muncul di log/payload');
  assert.match(logs.join('\n'), /Coba ulang tiap 5s/);
});
