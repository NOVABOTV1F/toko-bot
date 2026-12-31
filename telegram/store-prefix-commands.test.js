import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { handleStoreTelegramUpdate } from './store-agent.js';
import { getStoreUser } from './store-state.js';

// Harness: semua panggilan Telegram ditangkap stub, tidak ada jaringan live.
async function fixture(extra = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-store-prefix-'));
  const env = {
    TELEGRAM_STORE_BOT_TOKEN: 'store-token-test',
    TELEGRAM_STORE_DATA_PATH: path.join(dir, 'store.json'),
    STORE_STOCK_JSON: '{"telegram":{"free":2},"whatsapp":{"free":1}}',
    ...extra,
  };
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: requests.length } }) };
  };
  const call = update => handleStoreTelegramUpdate(update, { env, fetchImpl, now: () => new Date('2026-12-31T10:00:00.000Z'), startedAt: Date.now() - 60000, animeImageFetcher: async () => { throw new Error('offline'); } });
  const text = async (value, id = 21) => {
    const before = requests.length;
    const result = await call({ update_id: 500 + before, message: { chat: { id, type: 'private' }, from: { id, first_name: 'Lina' }, text: value } });
    const sent = requests.slice(before).filter(item => item.url.endsWith('/sendMessage')).map(item => JSON.parse(item.init.body));
    return { result, sent, last: sent.at(-1)?.text || '' };
  };
  return { dir, env, requests, call, text, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

test('bot toko membalas /menu, !menu, dan .menu dengan menu yang sama', async t => {
  const f = await fixture(); t.after(f.cleanup);
  const seen = [];
  for (const value of ['/menu', '!menu', '.menu', '/menu@NILADIGITAL_bot']) {
    const { result, sent } = await f.text(value);
    assert.equal(result.ignored, false, `${value} harus dibalas`);
    assert.ok(sent.length >= 1, `${value} harus mengirim minimal satu pesan`);
    const body = sent.map(item => item.text).join('\n');
    assert.match(body, /Saldo kamu/, `${value} harus menampilkan saldo menu`);
    const raw = sent.at(-1).reply_markup;
    const keyboard = (typeof raw === 'string' ? JSON.parse(raw) : raw || {}).inline_keyboard || [];
    const labels = keyboard.flat().map(button => button.text);
    assert.ok(labels.some(label => label.includes('Beli Bot')), `${value} harus punya tombol Beli Bot: ${labels.join(' | ')}`);
    seen.push(body.slice(0, 40));
  }
  assert.ok(new Set(seen).size === 1, `ketiga prefix harus menghasilkan menu yang sama: ${JSON.stringify(seen)}`);
});

test('perintah teks pelanggan memetakan ke layar yang benar', async t => {
  const f = await fixture(); t.after(f.cleanup);
  const cases = [
    ['!saldo', /Profil & Saldo/],
    ['.profile', /Profil & Saldo/],
    ['/bot saya', null],
    ['!order', /Bot Saya/],
    ['.bantuan', /Bantuan|Support|support/],
    ['/help', /Bantuan|Support|support/],
    ['!deposit', /Deposit|nominal/i],
    ['.transfer', /Transfer Saldo|ID Telegram/i],
    ['!vip', /User VIP/],
    ['.beli', /Pilih jenis bot/],
  ];
  for (const [value, pattern] of cases) {
    const { sent } = await f.text(value);
    assert.ok(sent.length >= 1, `${value} harus dibalas, bukan didiamkan`);
    if (pattern) assert.match(sent.map(item => item.text).join('\n'), pattern, `balasan ${value} salah`);
  }
  const unknown = await f.text('/ngawur');
  assert.match(unknown.last, /\/menu, !menu, atau \.menu/, `perintah tak dikenal harus mengajari cara pakai: ${unknown.last}`);
});

test('!cancel dan .cancel mengakhiri flow transfer', async t => {
  const f = await fixture(); t.after(f.cleanup);
  await f.text('/transfer', 31);
  const mid = await getStoreUser('31', { env: f.env });
  assert.equal(mid.flow?.type, 'transfer-recipient', 'flow transfer harus aktif');
  const done = await f.text('!cancel', 31);
  assert.match(done.last, /dibatalkan/i);
  const after = await getStoreUser('31', { env: f.env });
  assert.equal(after.flow, null, 'flow harus bersih setelah !cancel');
});

test('pesan di grup tetap tidak dijawab (desain privat) dan tidak bikin error', async t => {
  const f = await fixture(); t.after(f.cleanup);
  const before = f.requests.length;
  const result = await f.call({ update_id: 900, message: { chat: { id: -100123, type: 'group' }, from: { id: 41 }, text: '/menu' } });
  assert.equal(result.ignored, true);
  assert.equal(f.requests.length, before, 'bot toko tidak boleh mengirim apa pun ke grup');
});

test('bot toko masih membalas tanpa perintah (tidak diem total)', async t => {
  const f = await fixture(); t.after(f.cleanup);
  const { sent } = await f.text('halo kak');
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /\/menu, !menu, atau \.menu/);
});
