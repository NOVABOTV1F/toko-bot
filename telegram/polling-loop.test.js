import test from 'node:test';
import assert from 'node:assert/strict';
import { createTelegramPoller, describeTelegramError, pollingSettings } from './polling-loop.js';

const TOKEN = '123456789:SECRET-poller-token-value';
const logger = () => {
  const lines = [];
  return { lines, info: m => lines.push(String(m)), warn: m => lines.push(String(m)), error: m => lines.push(String(m)), log: m => lines.push(String(m)) };
};
const jsonResponse = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
// Timer nyata dengan delay 0 supaya loop selalu yields dan tes tidak bisa menggantung.
const fastTimers = () => ({ setTimeout: (fn) => setTimeout(fn, 0), clearTimeout: (id) => clearTimeout(id) });

function scriptedPoller({ name = 'owner', env = {}, scripts, onUpdates, log = logger() }) {
  const calls = [];
  let stoppedByHarness = false;
  const impl = async (url, init) => {
    const method = String(url).replace(/.*\/bot[^/]*\//, '');
    calls.push({ method, body: JSON.parse(init?.body || '{}') });
    const next = scripts.shift();
    if (next === undefined) {
      if (!stoppedByHarness) { stoppedByHarness = true; poller.stop(); }
      return jsonResponse({ ok: true, result: [] });
    }
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(method, calls) : next;
  };
  const poller = createTelegramPoller({
    name, token: TOKEN, env, fetchImpl: impl, logger: log, timers: fastTimers(), randomImpl: () => 0.5,
    onUpdates: onUpdates || (async () => {}),
  });
  return { poller, calls, log };
}

test('settings default ke long-poll 25 detik dan dapat disetel owner', () => {
  const defaults = pollingSettings({});
  assert.equal(defaults.timeoutSec, 25);
  assert.equal(defaults.fallbackTimeoutSec, 0);
  assert.equal(defaults.deleteWebhookOnStart, true);
  assert.equal(pollingSettings({ TELEGRAM_POLL_TIMEOUT_SEC: '50' }).timeoutSec, 50);
  assert.equal(pollingSettings({ TELEGRAM_POLL_TIMEOUT_SEC: '9999' }).timeoutSec, 55, 'timeout dibatasi <=55s');
  assert.equal(pollingSettings({ TELEGRAM_DELETE_WEBHOOK_ON_START: '0' }).deleteWebhookOnStart, false);
});

test('describeTelegramError memberi kategori aman dari cause undici', () => {
  assert.deepEqual(describeTelegramError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })), { kind: 'dns', code: 'ENOTFOUND' });
  assert.deepEqual(describeTelegramError(new Error('socket hang up')), { kind: 'socket', code: '' });
  assert.equal(describeTelegramError(new Error('certificate has expired')).kind, 'tls');
  assert.equal(describeTelegramError(Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } })).kind, 'connect');
});

test('poller memverifikasi token, melepas webhook, memproses update, lalu menaikkan offset', async () => {
  const seen = [];
  const scripts = [
    jsonResponse({ ok: true, result: { username: 'AccountStoreID_bot' } }),
    jsonResponse({ ok: true, result: true }),
    jsonResponse({ ok: true, result: [{ update_id: 10, message: { text: 'a' } }] }),
  ];
  const { poller, calls, log } = scriptedPoller({
    scripts,
    onUpdates: async update => { seen.push(update.update_id); await poller.stop(); },
  });
  await poller.start();
  assert.deepEqual(calls.map(c => c.method), ['getMe', 'deleteWebhook', 'getUpdates']);
  assert.equal(calls[2].body.timeout, 25);
  assert.equal(calls[2].body.offset, 0);
  assert.deepEqual(seen, [10]);
  const stats = poller.getStats();
  assert.equal(stats.verifiedUsername, 'AccountStoreID_bot');
  assert.equal(stats.updateCount, 1);
  assert.equal(stats.offset, 11, 'offset maju setelah update diproses');
  assert.equal(stats.running, false);
  assert.ok(!log.lines.join('\n').includes('SECRET-poller-token-value'), 'log tidak boleh memuat token');
});

test('fetch failed diklasifikasi aman, di-retry, lalu turun ke short-poll tanpa membocorkan token', async () => {
  const networkFailure = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('queryA'), { code: 'ENOTFOUND', syscall: 'getaddrinfo' }) });
  const scripts = [
    jsonResponse({ ok: true, result: { username: 'NILADIGITAL_bot' } }),
    jsonResponse({ ok: true, result: true }),
    networkFailure(), networkFailure(), networkFailure(),
    jsonResponse({ ok: true, result: [] }),
  ];
  const { poller, calls, log } = scriptedPoller({ env: { TELEGRAM_POLL_DEGRADE_AFTER: '3' }, scripts });
  await poller.start();
  const text = log.lines.join('\n');
  assert.match(text, /polling gagal \(dns ENOTFOUND; fetch failed queryA\); percobaan ulang ke-1 dalam [\d.]+s/);
  assert.match(text, /mode short-poll/);
  assert.match(text, /\[telegram-network\]/, 'diagnostik fetch lama tetap dipakai');
  assert.ok(!text.includes('SECRET-poller-token-value'), 'token tidak pernah muncul di log');
  const stats = poller.getStats();
  assert.equal(stats.totalFailures, 3);
  assert.ok(stats.okPolls >= 1, 'setelah retry, poll kembali sukses');
  const timeouts = calls.filter(c => c.method === 'getUpdates').map(c => c.body.timeout);
  assert.ok(timeouts.includes(0), `harus ada probe short-poll setelah 3 kegagalan, nyata: ${timeouts.join(',')}`);
  assert.ok(timeouts.filter(value => value === 0).length <= 1, 'short-poll hanya probe sampai koneksi terbukti hidup');
  assert.match(text, /kembali ke long-poll/);
});

test('handler yang meledak tidak menghambat offset dan dicatat', async () => {
  const scripts = [
    jsonResponse({ ok: true, result: { username: 'bot' } }),
    jsonResponse({ ok: true, result: true }),
    jsonResponse({ ok: true, result: [{ update_id: 5, message: { text: 'x' } }] }),
    jsonResponse({ ok: true, result: [{ update_id: 6, message: { text: 'y' } }] }),
  ];
  const { poller, log } = scriptedPoller({
    scripts,
    onUpdates: async update => { if (update.update_id === 5) throw new Error('handler meledak'); await poller.stop(); },
  });
  await poller.start();
  assert.equal(poller.getStats().handlerErrors, 1);
  assert.equal(poller.getStats().offset, 7, 'offset tetap maju walau handler gagal');
  assert.match(log.lines.join('\n'), /gagal diproses/);
});

test('HTTP 409 dicatat sebagai konflik poller ganda dan tetap dicoba', async () => {
  const scripts = [
    jsonResponse({ ok: true, result: { username: 'bot' } }),
    jsonResponse({ ok: true, result: true }),
    jsonResponse({ ok: false, error_code: 409, description: 'terminated by other getUpdates request' }, 409),
    jsonResponse({ ok: true, result: [] }),
  ];
  const { poller, calls, log } = scriptedPoller({ scripts });
  await poller.start();
  assert.match(log.lines.join('\n'), /409 Conflict/);
  assert.match(log.lines.join('\n'), /Hentikan duplikasi proses/);
  assert.ok(calls.filter(c => c.method === 'getUpdates').length >= 2, 'poller mencoba lagi setelah 409');
});

test('HTTP 429 menghormati retry_after Telegram', async () => {
  const waits = [];
  const scripts = [
    jsonResponse({ ok: true, result: { username: 'bot' } }),
    jsonResponse({ ok: true, result: true }),
    jsonResponse({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 7 } }),
    jsonResponse({ ok: true, result: [] }),
  ];
  const timers = { setTimeout: (fn, ms) => { if (ms) waits.push(ms); return setTimeout(fn, 0); }, clearTimeout: id => clearTimeout(id) };
  const log = logger();
  const calls = [];
  const impl = async (url, init) => {
    const method = String(url).replace(/.*\/bot[^/]*\//, '');
    calls.push(method);
    const next = scripts.shift();
    if (next === undefined) { poller.stop(); return jsonResponse({ ok: true, result: [] }); }
    return next;
  };
  const poller = createTelegramPoller({ name: 'store', token: TOKEN, env: {}, fetchImpl: impl, logger: log, timers, randomImpl: () => 0.5, onUpdates: async () => {} });
  await poller.start();
  assert.ok(waits.includes(7000), 'jeda memakai retry_after server');
  assert.match(log.lines.join('\n'), /rate limit Telegram 429; jeda nyata 7s/);
});

test('TELEGRAM_POLL_EXIT_ON_AUTH_FAILURE=1 menghentikan poller saat token ditolak', async () => {
  const scripts = [
    jsonResponse({ ok: true, result: { username: 'bot' } }),
    jsonResponse({ ok: true, result: true }),
    jsonResponse({ ok: false, error_code: 401, description: 'Unauthorized' }, 401),
    jsonResponse({ ok: true, result: [] }),
  ];
  const { poller, calls, log } = scriptedPoller({ scripts, env: { TELEGRAM_POLL_EXIT_ON_AUTH_FAILURE: '1' } });
  await poller.start();
  assert.equal(calls.filter(c => c.method === 'getUpdates').length, 1, 'jalur exit: tidak ada retry sama sekali');
  assert.match(log.lines.join('\n'), /token ditolak Telegram \(HTTP 401\)/);
  assert.equal(poller.getStats().running, false);
});

test('default: token ditolak TIDAK membunuh poller (biar start-all tidak mematikan service lain)', async () => {
  const seenStatus = [];
  const scripts = [
    jsonResponse({ ok: true, result: { username: 'bot' } }),
    jsonResponse({ ok: true, result: true }),
    jsonResponse({ ok: false, error_code: 401, description: 'Unauthorized' }, 401),
    jsonResponse({ ok: false, error_code: 401, description: 'Unauthorized' }, 401),
    method => { seenStatus.push('rejected'); return jsonResponse({ ok: true, result: [] }); },
  ];
  const { poller, calls, log } = scriptedPoller({
    scripts,
    env: { TELEGRAM_POLL_FATAL_RETRY_MS: '5000' },
  });
  // Harness berhenti otomatis saat skrip habis; loop harus tetap hidup sampai saat itu.
  await poller.start();
  const stats = poller.getStats();
  const authAttempts = calls.filter(c => c.method === 'getUpdates').length;
  assert.equal(authAttempts, 4, `2x ditolak lalu lanjut coba lagi (cobaan seharusnya 4, nyata: ${authAttempts})`);
  assert.equal(stats.authRejects, 2, `dua penolakan token harus tercatat: ${stats.authRejects}`);
  assert.equal(stats.running, false, 'berhenti hanya karena dihentikan harness, bukan karena 401');
  assert.match(log.lines.join('\n'), /token ditolak Telegram \(HTTP 401\)/);
  assert.match(log.lines.join('\n'), /Coba ulang tiap 5s/);
  assert.deepEqual(seenStatus, ['rejected'], 'setelah 401 poller tetap request lagi dan pulih');
});
