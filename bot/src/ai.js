const PROVIDERS = {
  gemini: {
    activeEnv: 'AI_GEMINI_ACTIVE_SLOT',
    keyEnv: slot => `AI_GEMINI_KEY_${slot}`,
    modelEnv: 'AI_MODEL_GEMINI',
    modelDefault: 'gemini-3.5-flash-lite',
    kind: 'gemini',
  },
  groq: {
    activeEnv: 'AI_GROQ_ACTIVE_SLOT',
    keyEnv: slot => `AI_GROQ_KEY_${slot}`,
    modelEnv: 'AI_MODEL_GROQ',
    modelDefault: 'llama-3.3-70b-versatile',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    kind: 'openai',
  },
  openrouter: {
    activeEnv: 'AI_OPENROUTER_ACTIVE_SLOT',
    keyEnv: slot => `AI_OPENROUTER_KEY_${slot}`,
    modelEnv: 'AI_MODEL_OPENROUTER',
    modelDefault: 'openai/gpt-oss-120b:free',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    kind: 'openai',
  },
};
const ORDER = ['gemini', 'groq', 'openrouter'];
const LEGACY_DKEY_BASE = (process.env.DKEY_BASE_URL || 'https://dkey.my.id/v1').replace(/\/$/, '');

function keyFor(provider) {
  const config = PROVIDERS[provider];
  const slot = Math.max(1, Math.min(5, Number(process.env[config.activeEnv]) || 1));
  const selected = String(process.env[config.keyEnv(slot)] || '').trim();
  if (selected) return selected;
  for (let candidate = 1; candidate <= 5; candidate += 1) {
    const key = String(process.env[config.keyEnv(candidate)] || '').trim();
    if (key) return key;
  }
  return '';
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
async function requestOpenAI(provider, key, model, messages, signal) {
  const config = PROVIDERS[provider];
  const response = await fetch(config.endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, max_tokens: 1200 }),
    signal,
  });
  return { response, data: await response.json().catch(() => ({})) };
}
async function requestGemini(key, model, messages, signal) {
  const rawBase = String(process.env.AI_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').trim();
  let base;
  try { base = new URL(rawBase); } catch { throw new Error('AI_GEMINI_BASE_URL is invalid.'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || !base.hostname || base.hostname === 'localhost' || base.hostname.endsWith('.localhost') || base.hostname.endsWith('.local')) throw new Error('AI_GEMINI_BASE_URL must be a public HTTPS API base URL.');
  const endpoint = `${base.href.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:generateContent`;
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
  const providers = requested === 'auto'
    ? ORDER.filter(provider => keyFor(provider))
    : (PROVIDERS[requested] && keyFor(requested) ? [requested] : ORDER.filter(provider => keyFor(provider)));
  if (!providers.length) return 'Layanan AI belum dikonfigurasi oleh owner.';
  const messages = messagesFor(prompt, Array.isArray(history) ? history : []);
  let hadTemporaryFailure = false;
  for (const provider of providers) {
    const key = keyFor(provider);
    const config = PROVIDERS[provider];
    const model = process.env[config.modelEnv] || config.modelDefault;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const result = config.kind === 'gemini'
        ? await requestGemini(key, model, messages, controller.signal)
        : await requestOpenAI(provider, key, model, messages, controller.signal);
      if (result.response.status === 429) return 'Layanan AI sedang mencapai batas provider; tunggu sampai reset limit.';
      if (!result.response.ok) {
        console.error('AI request failed', result.response.status);
        if (result.response.status >= 500 && requested === 'auto') { hadTemporaryFailure = true; continue; }
        return 'Layanan AI belum dapat memproses permintaan ini.';
      }
      const answer = provider === 'gemini' ? extractGemini(result.data) : answerText(result.data);
      return answer ? answer.slice(0, 12000) : 'Layanan AI belum memberi jawaban.';
    } catch (error) {
      if (error?.name === 'AbortError' && requested !== 'auto') return 'Permintaan AI melewati batas waktu.';
      if (requested === 'auto') { hadTemporaryFailure = true; continue; }
      return 'Layanan AI tidak dapat dihubungi. Coba lagi nanti.';
    } finally {
      clearTimeout(timer);
    }
  }
  return hadTemporaryFailure ? 'Provider AI sementara tidak dapat dihubungi.' : 'Layanan AI belum dapat memproses permintaan ini.';
}
