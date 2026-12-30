import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { storeAIKey, setActiveAIKey, setDefaultAIProvider, listAIKeySlots, maskKey, validateAIKey, storePrivateKey, validatePrivateKey } from './private-keys.js';

const fakeNaze = 'nz_live_test_key_0123456789';
const fakeDkey = 'dkeysk-bansos-test_key_0123456789';
const legacyFakeDkey = 'sk-bansos-test_key_0123456789';
const fakeGemini = 'fake_gemini_secret_for_tests_123456';
const envNames = ['ENV_FILE','OWNER_NUMBER','NAZE_API_KEY','DKEY_API_KEY','AI_GEMINI_KEY_1','AI_GEMINI_KEY_2','AI_GEMINI_ACTIVE_SLOT','AI_GROQ_KEY_2','AI_GROQ_ACTIVE_SLOT','AI_OPENROUTER_KEY_1','AI_OPENROUTER_ACTIVE_SLOT','DEFAULT_AI_PROVIDER'];
function saveEnv() { return Object.fromEntries(envNames.map(name => [name, process.env[name]])); }
function restoreEnv(saved) { for (const name of envNames) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; } }

test('owner key format validation does not echo submitted secrets', () => {
  assert.equal(validatePrivateKey('naze', fakeNaze), null);
  assert.equal(validatePrivateKey('dkey', fakeDkey), null);
  assert.equal(validatePrivateKey('dkey', legacyFakeDkey), null);
  assert.equal(validateAIKey('1', 2, fakeGemini), null);
  assert.equal(validateAIKey('v1', 2, fakeGemini), null);
  const error = validatePrivateKey('naze', fakeDkey);
  assert.match(error, /prefix/); assert.doesNotMatch(error, new RegExp(fakeDkey));
  const invalid = validateAIKey('9', 1, fakeGemini);
  assert.match(invalid, /Provider/); assert.doesNotMatch(invalid, new RegExp(fakeGemini));
  assert.match(validateAIKey('1', 4, fakeGemini), /slot 1–3/);
});

test('owner AI key slots persist privately, show only masks, and use explicit selection', async () => {
  const saved = saveEnv(), dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-owner-key-'));
  try {
    restoreEnv(Object.fromEntries(envNames.map(name => [name, undefined])));
    const env = path.join(dir, '.env');
    await fs.writeFile(env, 'BOT_PREFIX=.\n', { mode: 0o600 });
    const result = await storeAIKey('1', 2, fakeGemini, env);
    assert.deepEqual(result, { env: 'AI_GEMINI_KEY_2', provider: 'Gemini', slot: 2 });
    assert.equal(process.env.AI_GEMINI_ACTIVE_SLOT, '2');
    assert.equal((await fs.stat(env)).mode & 0o777, 0o600);
    const body = await fs.readFile(env, 'utf8');
    assert.match(body, /AI_GEMINI_KEY_2=fake_gemini_secret/);
    assert.match(body, /AI_GEMINI_ACTIVE_SLOT=2/);
    const slots = listAIKeySlots();
    assert.equal(slots[0].code, 'v1');
    assert.equal(slots[0].slots.length, 3);
    assert.equal(slots[0].slots[1].slotId, 'v1-2');
    assert.equal(slots[0].slots[1].env, 'AI_GEMINI_KEY_2');
    assert.equal(slots[0].slots[1].active, true);
    assert.equal(slots[0].slots[1].configured, true);
    assert.notEqual(slots[0].slots[1].masked, fakeGemini);
    assert.doesNotMatch(slots[0].slots[1].masked, /fake_gemini_secret/);
    assert.deepEqual(await setActiveAIKey('1', 2, env), { provider: 'Gemini', slot: 2 });
    assert.deepEqual(await setDefaultAIProvider('1', env), { id: 'gemini', label: 'Gemini' });
    assert.equal(process.env.DEFAULT_AI_PROVIDER, 'gemini');
  } finally { restoreEnv(saved); await fs.rm(dir, { recursive: true, force: true }); }
});

test('owner key updates default to the configured linadigital.env path', async () => {
  const saved = saveEnv(), dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-env-name-'));
  try {
    restoreEnv(Object.fromEntries(envNames.map(name => [name, undefined])));
    const target = path.join(dir, 'linadigital.env');
    process.env.ENV_FILE = target;
    await storeAIKey('v1', 1, fakeGemini);
    const body = await fs.readFile(target, 'utf8');
    assert.match(body, /AI_GEMINI_KEY_1=fake_gemini_secret/);
    assert.match(body, /AI_GEMINI_ACTIVE_SLOT=1/);
    assert.equal((await fs.stat(target)).mode & 0o777, 0o600);
  } finally { restoreEnv(saved); await fs.rm(dir, { recursive: true, force: true }); }
});

test('legacy key rotation atomically persists a private env file without exposing the key', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-owner-key-'));
  try {
    const env = path.join(dir, '.env'); await fs.writeFile(env, ['BOT_PREFIX=.', 'NAZE_API_KEY=oldvalue', 'OTHER=value', ''].join('\n'), { mode: 0o600 });
    const prior = process.env.NAZE_API_KEY;
    const result = await storePrivateKey('naze', fakeNaze, env);
    const file = await fs.readFile(env, 'utf8');
    assert.deepEqual(file.split(/\r?\n/).filter(Boolean), ['BOT_PREFIX=.', `NAZE_API_KEY=${fakeNaze}`, 'OTHER=value']);
    assert.equal((await fs.stat(env)).mode & 0o777, 0o600);
    assert.deepEqual(result, { env: 'NAZE_API_KEY', label: 'NaZe' }); assert.equal(process.env.NAZE_API_KEY, fakeNaze);
    if (prior === undefined) delete process.env.NAZE_API_KEY; else process.env.NAZE_API_KEY = prior;
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('general owner AI keys are not exposed through non-owner WhatsApp chats', async () => {
  const saved=saveEnv(),oldFetch=globalThis.fetch;
  process.env.OWNER_NUMBER='628765432100';process.env.AI_GEMINI_KEY_1=fakeGemini;
  let calls=0;globalThis.fetch=async()=>{calls++;return new Response('{}',{status:200});};
  const {handleMessages}=await import('./handlers.js');
  const sent=[];const sock={sendMessage:async(...args)=>{sent.push(args);return {key:{id:'test'}};}};
  try {
    await handleMessages(sock,[{key:{remoteJid:'628000000001@s.whatsapp.net'},message:{conversation:'.ai hi'}}]);
    assert.equal(calls,0);assert.match(sent.at(-1)[1].text,/hanya tersedia untuk owner/i);
  } finally {globalThis.fetch=oldFetch;restoreEnv(saved);}
});

test('owner key commands are owner-only and the list masks configured values', async () => {
  const saved = saveEnv();
  process.env.OWNER_NUMBER = '628765432100'; process.env.AI_GEMINI_KEY_1 = fakeGemini; process.env.AI_GEMINI_ACTIVE_SLOT = '1';
  const { handleMessages } = await import('./handlers.js');
  const sent = []; const sock = { sendMessage: async (...args) => { sent.push(args); return { key: { id: 'test' } }; } };
  try {
    await handleMessages(sock, [{ key: { remoteJid: '628765432100@s.whatsapp.net' }, message: { conversation: '.o' } }]);
    assert.match(sent.at(-1)[1].text, /PANEL OWNER MUTLAK/);
    assert.match(sent.at(-1)[1].text, /tidak menerima secret lewat WhatsApp/i);
    assert.doesNotMatch(sent.at(-1)[1].text, /fake_gemini_secret/);
    sent.length = 0;
    await handleMessages(sock, [{ key: { remoteJid: '628765432100@s.whatsapp.net' }, message: { conversation: '.list key' } }]);
    assert.match(sent.at(-1)[1].text, /Gemini/); assert.doesNotMatch(sent.at(-1)[1].text, /fake_gemini_secret/);
    sent.length = 0;
    await handleMessages(sock, [{ key: { remoteJid: '628000000001@s.whatsapp.net' }, message: { conversation: `.addkey-2-2 ${fakeGemini}` } }]);
    assert.match(sent.at(-1)[1].text, /Akses owner ditolak/);
    assert.notEqual(process.env.AI_GROQ_KEY_2, fakeGemini);
    sent.length = 0;
    await handleMessages(sock, [{ key: { remoteJid: '628765432100-1@g.us' }, message: { conversation: `.addkey-1-2 ${fakeGemini}` } }]);
    assert.match(sent.at(-1)[1].text, /Key tidak boleh dikirim melalui WhatsApp/);
    assert.notEqual(process.env.AI_GEMINI_KEY_2, fakeGemini);
    sent.length = 0;
    await handleMessages(sock, [{ key: { remoteJid: '628765432100@s.whatsapp.net' }, message: { conversation: `.addkey-2-2 ${fakeGemini}` } }]);
    assert.equal(sent.some(item => item[1].delete), true, 'owner key message is best-effort deleted');
    assert.match(sent.at(-1)[1].text, /tidak menerima atau menyimpan key/i);
    assert.notEqual(process.env.AI_GROQ_KEY_2, fakeGemini);
  } finally { restoreEnv(saved); }
});
