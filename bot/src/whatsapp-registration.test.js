import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registerWhatsAppMediaUser, isWhatsAppMediaUserActive, listWhatsAppMediaUsers, setWhatsAppMediaUserStatus } from './whatsapp-registration.js';

async function temporaryRoot(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-wa-access-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('WhatsApp registration stores only a keyed pseudonymous ID and grants explicit media access', async t => {
  const root = await temporaryRoot(t), phone = '6281234567890';
  const result = await registerWhatsAppMediaUser(phone, { root, now: '2026-12-31T00:00:00.000Z' });
  assert.equal(result.created, true);
  assert.equal(result.status, 'active');
  assert.equal(await isWhatsAppMediaUserActive(phone, { root }), true);
  assert.equal(await isWhatsAppMediaUserActive('6280000000000', { root }), false);
  const file = path.join(root, 'data', 'wa-media-registry.json');
  const content = await fs.readFile(file, 'utf8');
  assert.doesNotMatch(content, /6281234567890/);
  assert.match(content, new RegExp(result.id));
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
});

test('WhatsApp media access changes are owner-only and explicitly audited', async t => {
  const root = await temporaryRoot(t), env = { OWNER_CHAT_ID: '99112233' };
  const user = await registerWhatsAppMediaUser('6281234567890', { root });
  await assert.rejects(setWhatsAppMediaUserStatus(user.id, 'revoked', '1', { env, root }), /owner ditolak/i);
  const revoked = await setWhatsAppMediaUserStatus(user.id, 'revoked', env.OWNER_CHAT_ID, { env, root, now: '2026-12-31T01:00:00.000Z' });
  assert.equal(revoked.changed, true);
  assert.equal(await isWhatsAppMediaUserActive('6281234567890', { root }), false);
  const restored = await setWhatsAppMediaUserStatus(user.id, 'active', env.OWNER_CHAT_ID, { env, root, now: '2026-12-31T02:00:00.000Z' });
  assert.equal(restored.status, 'active');
  assert.equal(await isWhatsAppMediaUserActive('6281234567890', { root }), true);
  const listing = await listWhatsAppMediaUsers({ root });
  assert.equal(listing.users[0].id, user.id);
  assert.deepEqual(listing.audit.map(row => row.action), ['restore', 'revoke', 'register']);
  assert.doesNotMatch(JSON.stringify(listing), /6281234567890/);
});

test('corrupt registration file fails closed instead of granting access', async t => {
  const root = await temporaryRoot(t), file = path.join(root, 'data', 'wa-media-registry.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, '{broken');
  await assert.rejects(isWhatsAppMediaUserActive('6281234567890', { root }), /JSON|Unexpected/i);
  await assert.rejects(registerWhatsAppMediaUser('6281234567890', { root }));
});
