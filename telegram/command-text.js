/**
 * Parser perintah bersama untuk bot Telegram (bot toko, agent owner, agent utama).
 *
 * Masalah lama: regex hanya menerima "/" atau "." sehingga pesan seperti
 * "!menu" dianggap teks biasa dan bot terlihat "diem total".
 * Sekarang tiga prefix diterima serentak: "/", "!", "." (bisa ditambah via opsi).
 */
export const COMMAND_PREFIXES = Object.freeze(['/', '!', '.']);

// Buang karakter tak terlihat yang sering menempel saat copy-paste.
const stripInvisible = value => String(value ?? '').replace(/[\u200B\u200C\u200D\u2060\uFEFF]/g, '');

/**
 * @param {string} input teks pesan
 * @param {{prefixes?: string[]}} options
 * @returns {{name:string,args:string,prefix:string,botName:string}|null}
 */
export function parseCommand(input, { prefixes = COMMAND_PREFIXES } = {}) {
  const text = stripInvisible(input).trim();
  if (!text) return null;
  const list = [...new Set((Array.isArray(prefixes) ? prefixes : [prefixes])
    .map(item => String(item || '').trim())
    .filter(Boolean))];
  for (const prefix of list) {
    if (!text.startsWith(prefix)) continue;
    const body = text.slice(prefix.length).trim();
    const match = body.match(/^([A-Za-z0-9_][A-Za-z0-9_.+-]*)(?:@([A-Za-z0-9_]{3,32}))?(?:\s+([\s\S]*))?$/);
    if (!match) continue;
    return {
      name: match[1].toLowerCase(),
      args: stripInvisible(match[3] || '').trim(),
      prefix,
      botName: match[2] || '',
    };
  }
  return null;
}

/** Env BOT_PREFIX boleh satu karakter atau daftar dipisah koma (mis. ".,!"). */
export function commandPrefixes(env = process.env, fallback = COMMAND_PREFIXES) {
  const raw = String(env.BOT_PREFIX || '').split(',').map(item => stripInvisible(item).trim()).filter(Boolean);
  const merged = raw.length ? [...fallback, ...raw] : [...fallback];
  return [...new Set(merged.map(item => item[0]))].filter(Boolean);
}
