import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { consumeCustomerAIRequest, customerAISettingsFromEnv, getCustomerAISettings, updateCustomerAISettings } from './customer-ai-policy.js';

async function tempRoot(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-customer-ai-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('customer AI defaults to enabled with a small daily limit and clamps configuration', () => {
  assert.deepEqual(customerAISettingsFromEnv({}), { enabled: true, dailyLimit: 5 });
  assert.deepEqual(customerAISettingsFromEnv({ CUSTOMER_AI_ENABLED: 'off', CUSTOMER_AI_DAILY_LIMIT: '21' }), { enabled: false, dailyLimit: 5 });
  assert.deepEqual(customerAISettingsFromEnv({ CUSTOMER_AI_ENABLED: 'yes', CUSTOMER_AI_DAILY_LIMIT: '7' }), { enabled: true, dailyLimit: 7 });
});

test('customer quota is per user per Jakarta date, keyed anonymously and bounded', async t => {
  const root = await tempRoot(t), env = { CUSTOMER_AI_ENABLED: '1', CUSTOMER_AI_DAILY_LIMIT: '2' };
  assert.deepEqual(await getCustomerAISettings({ root, env }), { enabled: true, dailyLimit: 2 });
  assert.deepEqual(await consumeCustomerAIRequest('6281234567890', { root, env, now: new Date('2026-12-31T10:00:00Z') }), { allowed: true, used: 1, limit: 2, settings: { enabled: true, dailyLimit: 2 } });
  assert.equal((await consumeCustomerAIRequest('6281234567890', { root, env, now: new Date('2026-12-31T10:01:00Z') })).used, 2);
  const blocked = await consumeCustomerAIRequest('6281234567890', { root, env, now: new Date('2026-12-31T10:02:00Z') });
  assert.equal(blocked.allowed, false); assert.equal(blocked.reason, 'limit');
  assert.equal((await consumeCustomerAIRequest('6281234567891', { root, env, now: new Date('2026-12-31T10:02:00Z') })).allowed, true);
  assert.equal((await consumeCustomerAIRequest('6281234567890', { root, env, now: new Date('2027-01-01T00:00:00Z') })).used, 1);
  const usage = await fs.readFile(path.join(root, 'data/customer-ai/usage.json'), 'utf8');
  assert.doesNotMatch(usage, /6281234567890|6281234567891/);
  assert.equal((await fs.stat(path.join(root, 'data/customer-ai/identity.key'))).mode & 0o777, 0o600);
});

test('owner settings persist an on/off toggle and a safe daily limit ceiling', async t => {
  const root = await tempRoot(t), env = { CUSTOMER_AI_ENABLED: '1', CUSTOMER_AI_DAILY_LIMIT: '5' };
  assert.deepEqual(await updateCustomerAISettings({ enabled: false, dailyLimit: 3 }, { root, env }), { enabled: false, dailyLimit: 3 });
  assert.deepEqual(await getCustomerAISettings({ root, env }), { enabled: false, dailyLimit: 3 });
  assert.equal((await consumeCustomerAIRequest('user-one', { root, env })).reason, 'disabled');
  await updateCustomerAISettings({ enabled: true }, { root, env });
  assert.equal((await consumeCustomerAIRequest('user-one', { root, env })).used, 1);
  await assert.rejects(() => updateCustomerAISettings({ dailyLimit: 21 }, { root, env }), /1–20/);
  await assert.rejects(() => updateCustomerAISettings({ dailyLimit: 0 }, { root, env }), /1–20/);
});

test('corrupt usage file fails closed instead of granting unlimited AI', async t => {
  const root = await tempRoot(t);
  await fs.mkdir(path.join(root, 'data/customer-ai'), { recursive: true });
  await fs.writeFile(path.join(root, 'data/customer-ai/usage.json'), '{broken');
  await assert.rejects(() => consumeCustomerAIRequest('user-one', { root }), /tidak dapat dibaca/);
});
