import { isIP } from 'node:net';
const MAX_SLOTS = 3;
const PROVIDERS = {
  gemini: {
    activeEnv: 'AI_GEMINI_ACTIVE_SLOT', keyEnv: slot => `AI_GEMINI_KEY_${slot}`, baseEnv: slot => `AI_GEMINI_BASE_URL_${slot}`, legacyBaseEnv: 'AI_GEMINI_BASE_URL',
    baseDefault: 'https://generativelanguage.googleapis.com/v1beta', modelEnv: 'AI_MODEL_GEMINI', modelDefault: 'gemini-3.5-flash-lite', kind: 'gemini',
  },
  groq: {
    activeEnv: 'AI_GROQ_ACTIVE_SLOT', keyEnv: slot => `AI_GROQ_KEY_${slot}`, baseEnv: slot => `AI_GROQ_BASE_URL_${slot}`, baseDefault: 'https://api.groq.com/openai/v1',
    modelEnv: 'AI_MODEL_GROQ', modelDefault: 'llama-3.3-70b-versatile', kind: 'openai',
  },
  openrouter: {
    activeEnv: 'AI_OPENROUTER_ACTIVE_SLOT', keyEnv: slot => `AI_OPENROUTER_KEY_${slot}`, baseEnv: slot => `AI_OPENROUTER_BASE_URL_${slot}`, baseDefault: 'https://openrouter.ai/api/v1',
    modelEnv: 'AI_MODEL_OPENROUTER', modelDefault: 'openai/gpt-oss-120b:free', kind: 'openai',
  },
};
const ORDER = ['gemini', 'groq', 'openrouter'];
let lastSuccessfulAutoProvider = '';
const LEGACY_DKEY_BASE = (process.env.DKEY_BASE_URL || 'https://dkey.my.id/v1').replace(/\/$/, '');

function keySlotFor(provider) {
  const config = PROVIDERS[provider];
  const active = Number(process.env[config.activeEnv]) || 1;
  if (active >= 1 && active <= MAX_SLOTS && String(process.env[config.keyEnv(active)] || '').trim()) return active;
  for (let slot = 1; slot <= MAX_SLOTS; slot += 1) if (String(process.env[config.keyEnv(slot)] || '').trim()) return slot;
  return 0;
}
function keyFor(provider) {
  const slot = keySlotFor(provider);
  return slot ? String(process.env[PROVIDERS[provider].keyEnv(slot)] || '').trim() : '';
}
function keyCandidates(provider) {
  const slot = keySlotFor(provider);
  if (!slot) return [];
  return [{ key: String(process.env[PROVIDERS[provider].keyEnv(slot)] || '').trim(), slot, kind: 'primary' }];
}

function isTransientNetworkError(error) {
  return error?.name === 'AbortError' || error instanceof TypeError;
}
function baseFor(provider, slot) {
  const config = PROVIDERS[provider];
  const raw = String(process.env[config.baseEnv(slot)] || (slot === 1 && config.legacyBaseEnv ? process.env[config.legacyBaseEnv] : '') || config.baseDefault).trim();
  let base;
  try { base = new URL(raw); } catch { throw new Error('AI provider base URL tidak valid.'); }
  const host = base.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || !host || isIP(host) || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('AI provider base URL harus HTTPS publik.');
  return base.href.replace(/\/+$/, '');
}
export function selectedAIProvider() {
  const requested = String(process.env.DEFAULT_AI_PROVIDER || 'auto').toLowerCase();
  if (PROVIDERS[requested] && keyFor(requested)) return requested;
  const configured = ORDER.find(provider => keyFor(provider));
  if (configured) return configured;
  return 'none';
}
function messagesFor(prompt, history) {
  return [...history.slice(-8).filter(item => ['user', 'assistant'].includes(item.role)).map(item => ({ role: item.role, content: String(item.content || '').slice(0, 4000) })), { role: 'user', content: prompt.trim() }];
}
function answerText(data) {
  const value = data?.choices?.[0]?.message?.content;
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(part => typeof part?.text === 'string' ? part.text : '').join('').trim();
  return '';
}
async function requestOpenAI(provider, key, slot, model, messages, signal) {
  const endpoint = `${baseFor(provider, slot)}/chat/completions`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, max_tokens: 1200 }),
    signal,
  });
  return { response, data: await response.json().catch(() => ({})) };
}
async function requestGemini(key, slot, model, messages, signal) {
  const endpoint = `${baseFor('gemini', slot)}/models/${encodeURIComponent(model)}:generateContent`;
  const contents = messages.map(message => ({ role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text: message.content }] }));
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents, generationConfig: { maxOutputTokens: 1200 } }),
    signal,
  });
  return { response, data: await response.json().catch(() => ({})) };
}
function extractGemini(data) {
  return (data?.candidates?.[0]?.content?.parts || []).map(part => part?.text || '').join('').trim();
}
async function requestLegacyDkey(key, messages, signal) {
  const response = await fetch(`${LEGACY_DKEY_BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: process.env.AI_MODEL_GLM || 'dkey/deepseek-v4.1-flash', messages, max_tokens: 1200 }),
    signal,
  });
  return { response, data: await response.json().catch(() => ({})) };
}
export async function askDkey(prompt, history = []) {
  if (!prompt?.trim()) return 'Format: .aim <pertanyaan> atau .aic <pertanyaan>.';
  if (prompt.length > 12000) return 'Prompt maksimal 12.000 karakter.';
  const key = String(process.env.DKEY_API_KEY || '').trim();
  if (!key) return 'Layanan chatbot belum dikonfigurasi oleh owner.';
  const messages = messagesFor(prompt, Array.isArray(history) ? history : []);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const result = await requestLegacyDkey(key, messages, controller.signal);
    if (!result.response.ok) {
      console.error('DKEY request failed', result.response.status);
      return result.response.status === 429 ? 'Layanan chatbot sedang sibuk; coba lagi nanti.' : 'Layanan chatbot belum dapat memproses permintaan ini.';
    }
    const answer = answerText(result.data);
    return answer ? answer.slice(0, 12000) : 'Layanan chatbot belum memberi jawaban.';
  } catch (error) {
    return error?.name === 'AbortError' ? 'Permintaan chatbot melewati batas waktu.' : 'Layanan chatbot tidak dapat dihubungi. Coba lagi nanti.';
  } finally {
    clearTimeout(timer);
  }
}

export async function askAI(_selection, prompt, history = []) {
  if (!prompt?.trim()) return 'Format: .ai <pertanyaan>.';
  if (prompt.length > 12000) return 'Prompt maksimal 12.000 karakter.';
  const requested = String(process.env.DEFAULT_AI_PROVIDER || 'auto').toLowerCase();
  const configured = ORDER.filter(provider => keyFor(provider));
  const providers = requested === 'auto'
    ? (lastSuccessfulAutoProvider && configured.includes(lastSuccessfulAutoProvider)
      ? [...configured.slice(configured.indexOf(lastSuccessfulAutoProvider) + 1), ...configured.slice(0, configured.indexOf(lastSuccessfulAutoProvider) + 1)]
      : configured)
    : (PROVIDERS[requested] && keyFor(requested) ? [requested] : configured);
  if (!providers.length) return 'Layanan AI belum dikonfigurasi oleh owner.';
  const messages = messagesFor(prompt, Array.isArray(history) ? history : []);
  let hadTemporaryFailure = false;
  for (const provider of providers) {
    const config = PROVIDERS[provider];
    const model = process.env[config.modelEnv] || config.modelDefault;
    for (const candidate of keyCandidates(provider)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45000);
      try {
        const result = config.kind === 'gemini'
          ? await requestGemini(candidate.key, candidate.slot, model, messages, controller.signal)
          : await requestOpenAI(provider, candidate.key, candidate.slot, model, messages, controller.signal);
        if (result.response.status === 429) {
          // Quota/rate-limit responses are final for this request. Never rotate keys/providers to evade them.
          return 'Layanan AI sedang mencapai batas provider; tunggu sampai reset limit.';
        }
        if (!result.response.ok) {
          console.error('AI request failed', provider, result.response.status);
          if (result.response.status >= 500 && result.response.status <= 599) { hadTemporaryFailure = true; continue; }
          return 'Layanan AI belum dapat memproses permintaan ini.';
        }
        const answer = provider === 'gemini' ? extractGemini(result.data) : answerText(result.data);
        if (requested === 'auto') lastSuccessfulAutoProvider = provider;
        return answer ? answer.slice(0, 12000) : 'Layanan AI belum memberi jawaban.';
      } catch (error) {
        if (isTransientNetworkError(error)) { hadTemporaryFailure = true; continue; }
        console.error('AI request configuration failed', provider, error?.message || 'invalid configuration');
        return 'Layanan AI tidak dapat dihubungi. Coba lagi nanti.';
      } finally {
        clearTimeout(timer);
      }
    }
  }
  return hadTemporaryFailure ? 'Provider AI sementara tidak dapat dihubungi.' : 'Layanan AI belum dapat memproses permintaan ini.';
}
