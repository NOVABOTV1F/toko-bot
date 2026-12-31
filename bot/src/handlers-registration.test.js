import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { handleMessages } from './handlers.js';
import { isWhatsAppMediaUserActive } from './whatsapp-registration.js';

const makeSock = sent => ({ sendMessage: async (...args) => (sent.push(args), { key: { id: `sent-${sent.length}` } }) });
const message = (text, number = '6281234567890', group = false) => ({
  key: { remoteJid: group ? '12345@g.us' : `${number}@s.whatsapp.net`, ...(group ? { participant: `${number}@s.whatsapp.net` } : {}) },
  message: { conversation: text },
});

test('unregistered WhatsApp users are denied media downloads; private .register unlocks them', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-wa-handler-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sent = [], sock = makeSock(sent);
  await handleMessages(sock, [message('.tt https://youtu.be/example')], { registrationRoot: root });
  assert.equal(sent.length, 1);
  assert.match(sent[0][1].text, /pengguna terdaftar.*\.register/i);
  await handleMessages(sock, [message('.register')], { registrationRoot: root });
  assert.match(sent.at(-1)[1].text, /Pendaftaran berhasil/);
  assert.equal(await isWhatsAppMediaUserActive('6281234567890', { root }), true);
});

test('WhatsApp self-registration in a group does not grant media access', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-wa-group-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sent = [];
  await handleMessages(makeSock(sent), [message('.register', '6281234567890', true)], { registrationRoot: root });
  assert.match(sent[0][1].text, /chat pribadi/i);
  assert.equal(await isWhatsAppMediaUserActive('6281234567890', { root }), false);
});
