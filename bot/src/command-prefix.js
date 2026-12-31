/**
 * Prefix perintah untuk bot WhatsApp.
 *
 * BOT_PREFIX dipakai sebagai prefix utama (default "."), tapi user terbiasa
 * mengetik "!play" atau "/play". Semua prefix dinormalisasi ke command yang sama
 * supaya perintah tidak terlihat "diem" tanpa pesan apa pun.
 */
const DEFAULT_PREFIXES = ['.', '!', '/'];

export function commandPrefixes(env = process.env) {
  const configured = String(env.BOT_PREFIX || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
  const list = [...DEFAULT_PREFIXES, ...configured];
  // Hanya karakter non-alfanumerik yang boleh jadi prefix.
  return [...new Set(list.map(item => item[0]).filter(item => item && !/[A-Za-z0-9]/.test(item)))];
}

/**
 * @returns {{name:string,arg:string,rest:string,prefix:string}|null}
 */
export function parseCommand(text, env = process.env) {
  const value = String(text ?? '').replace(/[\u200B\u200C\u2060\uFEFF]/g, '').trim();
  if (!value) return null;
  for (const prefix of commandPrefixes(env)) {
    if (!value.startsWith(prefix)) continue;
    const body = value.slice(prefix.length).trim();
    if (!body) continue;
    const [raw = '', ...rest] = body.split(/\s+/);
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/.test(raw)) continue;
    return { name: raw.toLowerCase(), arg: rest.join(' '), rest: body.slice(raw.length).trim(), prefix };
  }
  return null;
}
