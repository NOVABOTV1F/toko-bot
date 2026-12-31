import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { handleMessages } from './handlers.js';
import { parseCommand, commandPrefixes } from './command-prefix.js';

const makeSock = sent => ({ sendMessage: async (...args) => (sent.push(args), { key: { id: `sent-${sent.length}` } }) });
const message = (text, number = '6281234567890', group = false) => ({
  key: { remoteJid: group ? '12345@g.us' : `${number}@s.whatsapp.net`, ...(group ? { participant: `${number}@s.whatsapp.net` } : {}) },
  message: { conversation: text },
});

test('parser WA menerima titik, seru, dan garis miring', () => {
  for (const prefix of ['.', '!', '/']) {
    const parsed = parseCommand(`${prefix}play joku`, {});
    assert.ok(parsed, `prefix ${prefix} harus dikenali`);
    assert.equal(parsed.name, 'play');
    assert.equal(parsed.arg, 'joku');
    assert.equal(parsed.prefix, prefix);
  }
  assert.equal(parseCommand('play joku', {}), null, 'teks biasa bukan perintah');
  assert.equal(parseCommand('#play', {}), null, 'prefix di luar daftar diabaikan');
  assert.deepEqual(commandPrefixes({ BOT_PREFIX: '#' }).sort(), ['#', '!', '.', '/'].sort());
  assert.deepEqual(commandPrefixes({ BOT_PREFIX: ',' }).sort(), ['!', '.', '/'].sort(), 'karakter aneh tidak dipakai sebagai prefix ganda');
});

test('bot WA membalas .play, !play, dan /play dengan balasan yang sama (tidak diem)', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-wa-prefix-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const previous = { ...process.env };
  process.env.BOT_PREFIX = '.';
  process.env.OWNER_NUMBER = '6289999999999';
  try {
    const bodies = [];
    for (const value of ['.play joku', '!play joku', '/play joku']) {
      const sent = [];
      await handleMessages(makeSock(sent), [message(value)], { registrationRoot: root });
      assert.ok(sent.length >= 1, `${value} harus dibalas, bukan didiamkan`);
      bodies.push(sent.map(args => String(args[1]?.text || args[1]?.caption || '')).join('|'));
    }
    assert.equal(new Set(bodies).size, 1, `ketiga prefix harus menghasilkan balasan yang sama: ${JSON.stringify(bodies)}`);
    assert.match(bodies[0], /pengguna terdaftar.*\.register|harus terdaftar/i);
    const ignored = [];
    await handleMessages(makeSock(ignored), [message('main yuk')], { registrationRoot: root });
    assert.equal(ignored.length, 0, 'teks biasa tidak boleh dianggap perintah media');
  } finally {
    for (const key of ['BOT_PREFIX', 'OWNER_NUMBER']) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  }
});
