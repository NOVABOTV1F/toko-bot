import test from 'node:test';
import assert from 'node:assert/strict';
import { askAI, askDkey, selectedAIProvider } from './ai.js';

const names = [
  'DEFAULT_AI_PROVIDER', 'AI_GEMINI_BASE_URL', 'AI_GEMINI_BASE_URL_1', 'AI_GEMINI_BASE_URL_2', 'AI_GEMINI_BASE_URL_3', 'AI_GEMINI_KEY_1', 'AI_GEMINI_KEY_2', 'AI_GEMINI_KEY_3', 'AI_GEMINI_ACTIVE_SLOT', 'AI_MODEL_GEMINI',
  'AI_GROQ_BASE_URL_1', 'AI_GROQ_BASE_URL_2', 'AI_GROQ_BASE_URL_3', 'AI_GROQ_KEY_1', 'AI_GROQ_KEY_2', 'AI_GROQ_KEY_3', 'AI_GROQ_ACTIVE_SLOT', 'AI_MODEL_GROQ', 'AI_OPENROUTER_BASE_URL_1', 'AI_OPENROUTER_BASE_URL_2', 'AI_OPENROUTER_BASE_URL_3', 'AI_OPENROUTER_KEY_1', 'AI_OPENROUTER_KEY_2', 'AI_OPENROUTER_KEY_3', 'AI_OPENROUTER_ACTIVE_SLOT', 'AI_MODEL_OPENROUTER',
  'DKEY_API_KEY', 'DKEY_BASE_URL',
];
function saveEnv() { return Object.fromEntries(names.map(name => [name, process.env[name]])); }
function restoreEnv(saved) { for (const name of names) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; } }
function clearEnv() { for (const name of names) delete process.env[name]; }

test('AI provider defaults to the first configured provider; empty provider slots are skipped', async () => {
  const saved = saveEnv(); clearEnv();
  try {
    assert.equal(selectedAIProvider(), 'none');
    process.env.DKEY_API_KEY = 'dkey-alone-must-not-enable-general-ai';
    assert.equal(selectedAIProvider(), 'none');
    assert.equal(await askAI('', 'Halo'), 'Layanan AI belum dikonfigurasi oleh owner.');
    delete process.env.DKEY_API_KEY;
    process.env.AI_GROQ_KEY_3 = 'fake_groq_key_for_tests_123456';
    process.env.AI_GROQ_ACTIVE_SLOT = '1';
    assert.equal(selectedAIProvider(), 'groq');
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('{}', { status: 200 });
    try { assert.equal(await askAI('', 'Halo'), 'Layanan AI belum memberi jawaban.'); } finally { globalThis.fetch = previousFetch; }
  } finally { restoreEnv(saved); }
});

test('a missing selected key slot is skipped for the first configured slot', () => {
  const saved = saveEnv(); clearEnv();
  try {
    process.env.AI_GEMINI_KEY_1 = 'fake_gemini_key_for_tests_123456';
    process.env.AI_GEMINI_ACTIVE_SLOT = '2';
    assert.equal(selectedAIProvider(), 'gemini');
  } finally { restoreEnv(saved); }
});

test('Gemini request uses the selected key slot without exposing it in the reply', async () => {
  const saved = saveEnv(), originalFetch = globalThis.fetch; clearEnv();
  process.env.DEFAULT_AI_PROVIDER = 'gemini';
  process.env.AI_GEMINI_KEY_2 = 'fake_gemini_key_for_tests_123456';
  process.env.AI_GEMINI_ACTIVE_SLOT = '2';
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = { url: String(url), options };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Jawaban tes.' }] } }] }) };
  };
  try {
    assert.equal(await askAI('', 'Halo', [{ role: 'assistant', content: 'Hai' }]), 'Jawaban tes.');
    assert.match(captured.url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent/);
    assert.equal(captured.options.headers['x-goog-api-key'], process.env.AI_GEMINI_KEY_2);
    assert.doesNotMatch(JSON.stringify(captured.options.body), /fake_gemini_key/);
  } finally { globalThis.fetch = originalFetch; restoreEnv(saved); }
});


test('Gemini supports an HTTPS custom base URL and rejects insecure URLs before sending the key', async () => {
  const saved=saveEnv(),originalFetch=globalThis.fetch;clearEnv();
  process.env.DEFAULT_AI_PROVIDER='gemini';process.env.AI_GEMINI_KEY_1='fake_gemini_key_for_tests_123456';
  let requested='';globalThis.fetch=async url=>{requested=String(url);return{ok:true,json:async()=>({candidates:[{content:{parts:[{text:'Custom OK'}]}}]})};};
  try {
    process.env.AI_GEMINI_BASE_URL_1='https://generativelanguage.googleapis.com/v1beta/';
    assert.equal(await askAI('','test'),'Custom OK');
    assert.match(requested,/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent/);
    process.env.AI_GEMINI_BASE_URL_1='http://127.0.0.1:8080';
    const before=requested;assert.equal(await askAI('','test'),'Layanan AI tidak dapat dihubungi. Coba lagi nanti.');assert.equal(requested,before);
  } finally {globalThis.fetch=originalFetch;restoreEnv(saved);}
});

test('Groq and OpenRouter use their configured API routes while errors stay generic', async () => {
  const saved = saveEnv(), originalFetch = globalThis.fetch; clearEnv();
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return { ok: calls.length !== 1, status: calls.length === 1 ? 429 : 200, json: async () => calls.length === 1 ? {} : { choices: [{ message: { content: 'OK' } }] } };
  };
  try {
    process.env.DEFAULT_AI_PROVIDER = 'groq'; process.env.AI_GROQ_KEY_1 = 'fake_groq_key_for_tests_123456';
    const rateLimit = await askAI('', 'Tes Groq');
    assert.match(rateLimit, /batas provider/i);
    assert.match(calls[0].url, /api\.groq\.com\/openai\/v1\/chat\/completions/);
    assert.doesNotMatch(rateLimit, /Groq|fake_groq/);
    process.env.DEFAULT_AI_PROVIDER = 'openrouter'; process.env.AI_OPENROUTER_KEY_1 = 'fake_openrouter_key_for_tests_123456';
    const answer = await askAI('', 'Tes OpenRouter');
    assert.equal(answer, 'OK');
    assert.match(calls[1].url, /openrouter\.ai\/api\/v1\/chat\/completions/);
  } finally { globalThis.fetch = originalFetch; restoreEnv(saved); }
});


test('each of three configured AI slots can use its own provider base URL', async () => {
  const saved=saveEnv(), originalFetch=globalThis.fetch; clearEnv();
  process.env.DEFAULT_AI_PROVIDER='groq'; process.env.AI_GROQ_KEY_2='fake_groq_key_for_tests_123456'; process.env.AI_GROQ_ACTIVE_SLOT='2';
  process.env.AI_GROQ_BASE_URL_2='https://groq-slot-two.example/v1';
  let requested=''; globalThis.fetch=async url=>{requested=String(url);return new Response(JSON.stringify({choices:[{message:{content:'Slot URL OK'}}]}),{status:200});};
  try { assert.equal(await askAI('','test'),'Slot URL OK'); assert.equal(requested,'https://groq-slot-two.example/v1/chat/completions');
    process.env.AI_GROQ_BASE_URL_2='http://127.0.0.1:8080'; const before=requested; assert.equal(await askAI('','test'),'Layanan AI tidak dapat dihubungi. Coba lagi nanti.'); assert.equal(requested,before);
  } finally {globalThis.fetch=originalFetch; restoreEnv(saved);}
});

test('DKEY commands use only DKEY endpoint and never fall through to general providers', async () => {
  const saved = saveEnv(), originalFetch = globalThis.fetch; clearEnv();
  process.env.AI_GEMINI_KEY_1 = 'fake_gemini_key_for_tests_123456';
  process.env.DKEY_API_KEY = 'fake_dkey_key_for_tests_123456';
  let requested = '';
  globalThis.fetch = async (url, options) => {
    requested = String(url);
    assert.equal(options.headers.Authorization, `Bearer ${process.env.DKEY_API_KEY}`);
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'DKEY OK' } }] }) };
  };
  try {
    assert.equal(selectedAIProvider(), 'gemini');
    assert.equal(await askDkey('test'), 'DKEY OK');
    assert.match(requested, /dkey\.my\.id\/v1\/chat\/completions/);
    assert.doesNotMatch(requested, /generativelanguage/);
  } finally { globalThis.fetch = originalFetch; restoreEnv(saved); }
});

test('automatic provider fallback skips empty providers but never bypasses 429 quotas', async () => {
  const saved = saveEnv(), originalFetch = globalThis.fetch; clearEnv();
  process.env.DEFAULT_AI_PROVIDER = 'auto';
  process.env.AI_GEMINI_KEY_1 = 'fake_gemini_key_for_tests_123456';
  process.env.AI_GROQ_KEY_1 = 'fake_groq_key_for_tests_123456';
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    if (calls.length === 1) return new Response('{}', { status: 503 });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Groq fallback' } }] }), { status: 200 });
  };
  try {
    assert.equal(await askAI('', 'test'), 'Groq fallback');
    assert.equal(calls.length, 2);
    calls.length = 0;
    globalThis.fetch = async url => { calls.push(String(url)); return new Response('{}', { status: 429 }); };
    assert.match(await askAI('', 'test'), /batas provider/i);
    assert.equal(calls.length, 1);
  } finally { globalThis.fetch = originalFetch; restoreEnv(saved); }
});


test('auto mode alternates configured providers on successful requests and 429 does not retry', async () => {
  const saved = saveEnv(), originalFetch = globalThis.fetch; clearEnv();
  process.env.DEFAULT_AI_PROVIDER = 'auto';
  process.env.AI_GEMINI_KEY_1 = 'fake_gemini_key_for_tests_123456';
  process.env.AI_GROQ_KEY_1 = 'fake_groq_key_for_tests_123456';
  process.env.AI_OPENROUTER_KEY_1 = 'fake_openrouter_key_for_tests_123456';
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (calls.length === 4) return new Response('{}', { status: 429 });
    if (String(url).includes('generativelanguage')) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }), { status: 200 });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 });
  };
  try {
    for (let i = 0; i < 3; i++) assert.equal(await askAI('', 'test'), 'OK');
    const order = calls.slice(0, 3).map(url => url.includes('generativelanguage') ? 'gemini' : url.includes('groq.com') ? 'groq' : 'openrouter');
    assert.equal(new Set(order).size, 3, 'all three providers are visited once before repeating');
    assert.match(await askAI('', 'test'), /batas provider/i);
    assert.equal(calls.length, 4, 'HTTP 429 stops that request without trying another provider');
  } finally { globalThis.fetch = originalFetch; restoreEnv(saved); }
});
