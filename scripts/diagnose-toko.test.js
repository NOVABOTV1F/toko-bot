import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfigLines, describeSecret, formatPollerRows, formatOnlineRow, probeTelegram, buildDiagnoseReport } from './diagnose-toko.js';

const FAKE_STORE_TOKEN = '111111111:AAFAKEFAKEFAKEFAKEfake00000000000aa';
const FAKE_OWNER_TOKEN = '222222222:BBFAKEFAKEFAKEFAKEfake11111111111bb';

test('describeSecret tidak pernah menampilkan nilai rahasia', () => {
  assert.equal(describeSecret(''), 'KOSONG');
  assert.equal(describeSecret(null), 'KOSONG');
  const shape = describeSecret(FAKE_STORE_TOKEN);
  assert.match(shape, /format token bot valid/);
  assert.doesNotMatch(shape, /AAFAKE|111111111:AA/, `token tidak boleh muncul: ${shape}`);
  const odd = describeSecret('linadigital-password-rahasia-123');
  assert.match(odd, /bukan format/);
  assert.doesNotMatch(odd, /password-rahasia/, `nilai lain juga tidak boleh muncul: ${odd}`);
});

test('baris konfigurasi hanya status, plus peringatan service yang tidak ikut jalan', () => {
  const lines = buildConfigLines({
    TELEGRAM_STORE_BOT_TOKEN: FAKE_STORE_TOKEN,
    TELEGRAM_OWNER_BOT_TOKEN: '',
    OWNER_CHAT_ID: '11',
    WHATSAPP_ENABLED: '1',
    PORT: '8080',
  }).join('\n');
  assert.doesNotMatch(lines, /AAFAKE|111111111:/, 'token dilarang tampil di laporan');
  assert.match(lines, /TELEGRAM_STORE_BOT_TOKEN: terisi/);
  assert.match(lines, /TELEGRAM_OWNER_BOT_TOKEN: KOSONG/);
  assert.match(lines, /whatsapp-bot/, 'WHATSAPP_ENABLED=1 harus muncul di daftar service');
  const badOwner = buildConfigLines({ OWNER_CHAT_ID: 'bukan-angka' }).join('\n');
  assert.match(badOwner, /bukan angka/);
});

test('status poller ditampilkan apa adanya termasuk token ditolak dan 409', () => {
  const rows = formatPollerRows([
    { name: 'telegram-store', running: false, okPolls: 12, updateCount: 3, handlerErrors: 0, consecutiveFailures: 4, lastErrorKind: 'auth', lastErrorCode: 401, authRejects: 4, lastSuccessAt: '2026-12-31T10:00:00.000Z' },
    { name: 'telegram', running: true, okPolls: 90, updateCount: 20, consecutiveFailures: 0, lastErrorKind: 'conflict', lastHttpStatus: 409, nextRetryInMs: 5000 },
  ]).join('\n');
  assert.match(rows, /nama telegram-store · running TIDAK/);
  assert.match(rows, /token ditolak 4x/);
  assert.match(rows, /error terakhir conflict · HTTP 409/);
  assert.match(rows, /coba lagi 5s/);
  assert.match(formatPollerRows([]).join('\n'), /belum ada file status poller/);
});

test('probeTelegram memanggil getMe/getWebhookInfo/getUpdates tanpa membocorkan token di hasil', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body });
    if (url.endsWith('/getMe')) return { ok: true, status: 200, json: async () => ({ ok: true, result: { username: 'NILADIGITAL_bot' } }) };
    if (url.endsWith('/getWebhookInfo')) return { ok: true, status: 200, json: async () => ({ ok: true, result: { url: 'https://example.com/hooks/private-path', pending_update_count: 7, last_error_message: 'download failed https://example.com/x' } }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, result: [{ update_id: 1 }, { update_id: 2 }] }) };
  };
  const result = await probeTelegram({ token: FAKE_STORE_TOKEN, fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.username, 'NILADIGITAL_bot');
  assert.equal(result.webhookSet, true);
  assert.equal(result.pendingUpdateCount, 7);
  assert.equal(result.queuedSample, 2);
  assert.deepEqual(calls.map(call => call.url.split('/').pop()), ['getMe', 'getWebhookInfo', 'getUpdates']);
  const line = formatOnlineRow('bot toko', result);
  assert.doesNotMatch(line, /AAFAKE|private-path|example\.com/, `baris laporan harus disanitasi: ${line}`);
  assert.match(line, /WEBHOOK AKTIF/);

  const empty = await probeTelegram({ token: '', fetchImpl });
  assert.deepEqual({ ok: empty.ok, kind: empty.kind }, { ok: false, kind: 'token-kosong' });
  const weird = await probeTelegram({ token: 'bukan-token', fetchImpl });
  assert.equal(weird.kind, 'token-format-salah');
});

test('probeTelegram meredam error jaringan: tanpa URL, tanpa token', async () => {
  const fetchImpl = async () => { throw Object.assign(new TypeError('fetch failed https://api.telegram.org/bot' + FAKE_STORE_TOKEN + '/getMe'), { cause: { code: 'ENOTFOUND' } }); };
  const result = await probeTelegram({ token: FAKE_STORE_TOKEN, fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'ENOTFOUND');
  const line = formatOnlineRow('bot toko', result);
  assert.doesNotMatch(line, /AAFAKE|api\.telegram\.org/, `error harus disanitasi: ${line}`);
});

test('laporan penuh berjalan dengan fs/fetch tiruan dan tetap bebas rahasia', async () => {
  const dir = '/repo';
  const statfsCalls = [];
  const fsImpl = {
    async readdir(target) { if (String(target).endsWith('telegram-poller-status')) return ['telegram-store.json', 'skip.txt']; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
    async readFile() { return JSON.stringify({ name: 'telegram-store', running: true, okPolls: 4, consecutiveFailures: 0, lastErrorKind: 'network', lastErrorCode: 'ETIMEDOUT', lastSuccessAt: '2026-12-31T10:00:00.000Z' }); },
    async stat(target) { return { mode: 0o644, isDirectory: () => String(target).endsWith('data'), }; },
    async statfs() { statfsCalls.push(1); return { bsize: 4096, bavail: 200_000 }; },
  };
  const fetchImpl = async url => ({ ok: true, status: 200, json: async () => url.endsWith('/getMe')
    ? { ok: true, result: { username: url.includes(FAKE_STORE_TOKEN) ? 'NILADIGITAL_bot' : 'AccountStoreID_bot' } }
    : { ok: true, result: { url: '', pending_update_count: 0 } } });
  const report = await buildDiagnoseReport({
    env: { TELEGRAM_STORE_BOT_TOKEN: FAKE_STORE_TOKEN, TELEGRAM_OWNER_BOT_TOKEN: FAKE_OWNER_TOKEN, OWNER_CHAT_ID: '11', WHATSAPP_ENABLED: '1', POLLER_STATUS_DIR: '/repo/data/telegram-poller-status' },
    online: true,
    fetchImpl,
    fsImpl,
    root: dir,
  });
  assert.match(report, /DIAGNOSA TOKO-BOT/);
  assert.match(report, /nama telegram-store/);
  assert.match(report, /bot toko: token diterima, bot @NILADIGITAL_bot/);
  assert.match(report, /permission 644.*chmod 600/);
  assert.match(report, /LANGKAH BERIKUTNYA/);
  assert.doesNotMatch(report, /AAFAKE|BBFAKE/, 'laporan tidak boleh memuat token, bahkan yang tiruan');
  assert.ok(statfsCalls.length >= 1, 'disk dibaca lewat statfs');
});
