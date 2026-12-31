import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { handleMessages } from './handlers.js';

function withEnv(values, fn) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) value === undefined ? delete process.env[key] : process.env[key] = value;
  return Promise.resolve().then(fn).finally(() => {
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value;
  });
}
function mockSock(sent) { return { sendMessage: async (jid, message) => { sent.push({ jid, ...message }); } }; }
function customerMessage(number, text) { return { key: { remoteJid: `${number}@s.whatsapp.net` }, message: { conversation: text } }; }
async function tempRoot(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-customer-ai-handler-')); t.after(() => fs.rm(root, { recursive: true, force: true })); return root; }

test('owner-disabled customer AI rejects before any provider request', async t => {
  const root = await tempRoot(t), sent = [];
  const oldFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ choices: [{ message: { content: 'should not run' } }] }), { status: 200 }); };
  await withEnv({ CUSTOMER_AI_ENABLED: '0', CUSTOMER_AI_DAILY_LIMIT: '5', OWNER_NUMBER: '', DKEY_API_KEY: 'test-key' }, async () => {
    await handleMessages(mockSock(sent), [customerMessage('6281234500000', '.aim hello')], { customerAIPath: root });
  });
  globalThis.fetch = oldFetch;
  assert.match(sent[0].text, /dimatikan oleh owner/);
  await assert.rejects(fs.stat(path.join(root, 'data/customer-ai/identity.key')));
  assert.doesNotMatch(sent[0].text, /DKEY|provider/i);
  assert.equal(calls, 0);
});

test('customer AI enforces a per-user daily cap and limits prompt size', async t => {
  const root = await tempRoot(t), sent = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: 'jawaban dummy' } }] }), { status: 200 });
  try {
    await withEnv({ CUSTOMER_AI_ENABLED: '1', CUSTOMER_AI_DAILY_LIMIT: '1', OWNER_NUMBER: '', DKEY_API_KEY: 'test-key' }, async () => {
      const message = customerMessage('6281234500001', '.aim hello');
      await handleMessages(mockSock(sent), [message], { customerAIPath: root });
      await handleMessages(mockSock(sent), [message], { customerAIPath: root });
      await handleMessages(mockSock(sent), [customerMessage('6281234500002', `.aic ${'x'.repeat(2001)}`)], { customerAIPath: root });
    });
  } finally { globalThis.fetch = oldFetch; }
  assert.equal(sent[0].text, 'jawaban dummy');
  assert.match(sent[1].text, /Batas AI harian tercapai/);
  assert.match(sent[2].text, /maksimal 2.000 karakter/);
  const stored = await fs.readFile(path.join(root, 'data/customer-ai/usage.json'), 'utf8');
  assert.doesNotMatch(stored, /6281234500001|6281234500002/);
});
