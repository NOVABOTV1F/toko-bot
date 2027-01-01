// Sumber foto anime khusus bot OWNER (Toko Digital Lina).
// Aturan:
//  - hanya host yang diizinkan (nekos.best untuk kategori, api.jikan.moe untuk cari nama);
//  - tidak scraping Pinterest/Google;
//  - kredit artist + sumber selalu ditempel;
//  - gambar diturunkan ke maks 1280 px supaya hemat RAM/disk server 1 GB;
//  - tidak ada file sementara yang tertinggal (semua di memori, dibersihkan saat keluar);
//  - kalau unduh gagal, hasilnya jujur: { ok: false, error } — tidak pernah "berhasil" palsu.

const NEKOS_API = 'https://nekos.best/api/v2';
const JIKAN_API = 'https://api.jikan.moe/v4';
const USER_AGENT = 'TokoDigitalLina/1.0 (bot owner; github.com/NOVABOTV1F/toko-bot)';
const ALLOWED_IMAGE_HOSTS = new Set([
  'nekos.best', 'cdn.nekos.best',
  'api.jikan.moe', 'cdn.mangopipe.com', 'cdn2.mangopipe.net', 'cdn3.mangopipe.net',
]);
const ALLOWED_API_HOSTS = new Set(['nekos.best', 'api.jikan.moe']);
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const FALLBACK_CATEGORIES = ['neko', 'waifu', 'shinobu', 'megumin', 'bully', 'cuddle', 'cry', 'hug', 'kiss', 'lick', 'pat', 'poke', 'smug', 'baka', 'stare', 'yeet', 'blush', 'smile', 'wave', 'highfive', 'handhold', 'nom', 'feed', 'greet', 'dance', 'think', 'angry', 'sad', 'scream', 'laugh', 'tickled'];
const categoryCache = { value: null, fetchedAt: 0 };
const cooldowns = new Map();

const seconds = value => Math.max(1000, Number(value) || 0);

function httpsUrl(value, hosts = ALLOWED_IMAGE_HOSTS) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && hosts.has(url.hostname) ? url : null;
  } catch { return null; }
}

async function fetchWithTimeout(fetchImpl, url, { timeoutMs = 12000, headers } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), seconds(timeoutMs));
  try {
    return await fetchImpl(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json,image/*,*/*', ...headers }, signal: controller.signal });
  } finally { clearTimeout(timer); }
}

/** Baca bytes dengan plafon ketat (response bisa berbohong soal content-length). */
async function readCapped(response, maxBytes = MAX_IMAGE_BYTES) {
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (declared > maxBytes) throw new Error(`Gambar terlalu besar (${Math.round(declared / 1024 / 1024)} MB).`);
  const type = String(response.headers?.get?.('content-type') || '').split(';')[0].toLowerCase();
  if (type && !IMAGE_TYPES.has(type)) throw new Error('Sumber tidak mengembalikan gambar.');
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value?.byteLength || 0;
        if (size > maxBytes) { await reader.cancel().catch(() => {}); throw new Error('Gambar melewati batas ukuran server.'); }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock?.(); }
    return { buffer: Buffer.concat(chunks, size), mime: type || 'image/jpeg' };
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new Error('Gambar kosong.');
  if (buffer.length > maxBytes) throw new Error('Gambar melewati batas ukuran server.');
  return { buffer, mime: type || 'image/jpeg' };
}

/** Kecilkan ke maks `maxPixels` sisi terpanjang. GIF dibiarkan (menjaga animasi) selama masih di bawah plafon. */
export async function downscaleImage(buffer, mime, { maxPixels = 1280, importSharp = () => import('sharp') } = {}) {
  if (String(mime).includes('gif')) return { buffer, mime, downscaled: false, note: 'GIF dipertahankan (animasi), tanpa resize' };
  let sharp;
  try { ({ default: sharp } = await importSharp()); } catch { return { buffer, mime, downscaled: false, note: 'sharp tidak tersedia; foto dikirim apa adanya' }; }
  if (!sharp) return { buffer, mime, downscaled: false, note: 'sharp tidak tersedia; foto dikirim apa adanya' };
  try {
    const image = sharp(buffer, { failOn: 'none' });
    const meta = await image.metadata();
    const longest = Math.max(Number(meta.width) || 0, Number(meta.height) || 0);
    if (!longest || longest <= maxPixels) return { buffer, mime, downscaled: false, width: meta.width, height: meta.height };
    const resized = await image.resize({ width: Math.min(longest, maxPixels), height: Math.min(longest, maxPixels), fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    if (!resized?.length) return { buffer, mime, downscaled: false, note: 'resize gagal; foto asli dikirim' };
    return { buffer: resized, mime: 'image/jpeg', downscaled: true, width: Math.min(longest, maxPixels), height: Math.min(longest, maxPixels) };
  } catch {
    return { buffer, mime, downscaled: false, note: 'resize gagal; foto asli dikirim' };
  }
}

/** Kategori yang tersedia (cache 6 jam; kalau API mati, pakai daftar bawaan). */
export async function listAnimeCategories({ fetchImpl = globalThis.fetch, env = process.env, now = Date.now() } = {}) {
  const ttl = seconds(Number(env.ANIME_CATEGORY_TTL_MS || 6 * 60 * 60 * 1000));
  if (categoryCache.value && now - categoryCache.fetchedAt < ttl) return categoryCache.value;
  try {
    const response = await fetchWithTimeout(fetchImpl, `${NEKOS_API}/endpoints`, { timeoutMs: env.ANIME_TIMEOUT_MS });
    if (!response?.ok) throw new Error(`HTTP ${response?.status || '?'}`);
    const data = await response.json();
    const names = Object.keys(data || {}).filter(name => /^[a-z][a-z0-9-]{1,23}$/.test(name));
    if (!names.length) throw new Error('daftar kosong');
    categoryCache.value = names; categoryCache.fetchedAt = now;
    return names;
  } catch {
    return categoryCache.value || FALLBACK_CATEGORIES;
  }
}

/** Satu foto acak dari kategori tertentu + kredit artist/sumber. */
export async function fetchCategoryAnime({ category = 'waifu', fetchImpl = globalThis.fetch, env = process.env, now = Date.now(), rng = Math.random, importSharp } = {}) {
  const key = String(category || 'waifu').trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{1,23}$/.test(key)) return { ok: false, error: 'Nama kategori tidak valid (huruf kecil saja, contoh: waifu, neko, hug).' };
  const known = await listAnimeCategories({ fetchImpl, env, now });
  if (!known.includes(key)) return { ok: false, error: `Kategori "${key}" tidak ada di sumber. Contoh yang ada: ${known.slice(0, 8).join(', ')}.` };
  let payload;
  try {
    const response = await fetchWithTimeout(fetchImpl, `${NEKOS_API}/${key}`, { timeoutMs: env.ANIME_TIMEOUT_MS });
    if (!response?.ok) throw new Error(`HTTP ${response?.status || '?'}`);
    payload = await response.json();
  } catch (error) {
    return { ok: false, error: `Sumber nekos.best tidak dapat dihubungi dari server (${String(error?.message || error).slice(0, 80)}).` };
  }
  const results = Array.isArray(payload?.results) ? payload.results : [];
  if (!results.length) return { ok: false, error: `Sumber tidak mengirim hasil untuk kategori "${key}" sekarang. Coba kategori lain.` };
  const pick = results[Math.floor(rng() * results.length) % results.length] || results[0];
  const imageUrl = httpsUrl(pick?.url);
  if (!imageUrl) return { ok: false, error: 'Tautan gambar dari sumber tidak diizinkan (host asing).' };
  let image;
  try {
    const response = await fetchWithTimeout(fetchImpl, imageUrl.toString(), { timeoutMs: env.ANIME_TIMEOUT_MS });
    if (!response?.ok) throw new Error(`HTTP ${response?.status || '?'}`);
    image = await readCapped(response, Number(env.ANIME_MAX_IMAGE_MB || 6) * 1024 * 1024);
  } catch (error) {
    return { ok: false, error: `Foto gagal diunduh dari sumber (${String(error?.message || error).slice(0, 80)}). Tidak ada yang dikirim.` };
  }
  const scaled = await downscaleImage(image.buffer, image.mime, { maxPixels: Number(env.ANIME_MAX_PIXELS || 1280), importSharp });
  const artist = String(pick.artist_name || 'tidak dicantumkan').slice(0, 80);
  const href = httpsUrl(pick.artist_href, ALLOWED_IMAGE_HOSTS) || (String(pick.artist_href || '').startsWith('https://') ? String(pick.artist_href).slice(0, 200) : '');
  const source = httpsUrl(pick.source_url, ALLOWED_IMAGE_HOSTS) || (String(pick.source_url || '').startsWith('https://') ? String(pick.source_url).slice(0, 200) : '');
  return {
    ok: true,
    buffer: scaled.buffer,
    mime: scaled.mime,
    downscaled: scaled.downscaled === true,
    note: scaled.note || null,
    category: key,
    credit: `🎨 Artist: ${artist}${href ? ` · ${href}` : ''}${source ? `\nSumber: ${source}` : ''}\nvia nekos.best (kategori ${key})`,
    artist,
    artistHref: href || null,
    sourceUrl: source || null,
    bytes: scaled.buffer.length,
  };
}

/** Cari foto karakter berdasarkan nama lewat Jikan (MyAnimeList). Fallback jujur kalau sumber mati. */
export async function fetchAnimeByName({ query = '', fetchImpl = globalThis.fetch, env = process.env, importSharp } = {}) {
  const name = String(query || '').trim().slice(0, 80);
  if (name.length < 2) return { ok: false, error: 'Kirim nama karakter, contoh: /reqanime Sayuri.' };
  let payload;
  try {
    const response = await fetchWithTimeout(fetchImpl, `${JIKAN_API}/characters?limit=3&q=${encodeURIComponent(name)}`, { timeoutMs: env.ANIME_TIMEOUT_MS });
    if (!response?.ok) throw new Error(`HTTP ${response?.status || '?'}`);
    payload = await response.json();
  } catch (error) {
    return { ok: false, error: `Pencarian nama (Jikan) tidak bisa dihubungi dari server (${String(error?.message || error).slice(0, 80)}). Pakai /anime <kategori> saja.` };
  }
  const found = (Array.isArray(payload?.data) ? payload.data : []).map(row => ({
    name: String(row?.name || row?.name_full || '').slice(0, 80),
    url: httpsUrl(row?.images?.webp?.image_url || row?.images?.jpg?.image_url),
    source: httpsUrl(row?.url),
  })).filter(row => row.url);
  if (!found.length) return { ok: false, error: `Karakter "${name}" tidak ditemukan di Jikan, atau gambarnya tidak tersedia.` };
  const pick = found[0];
  let image;
  try {
    const response = await fetchWithTimeout(fetchImpl, pick.url.toString(), { timeoutMs: env.ANIME_TIMEOUT_MS });
    if (!response?.ok) throw new Error(`HTTP ${response?.status || '?'}`);
    image = await readCapped(response, Number(env.ANIME_MAX_IMAGE_MB || 6) * 1024 * 1024);
  } catch (error) {
    return { ok: false, error: `Foto "${pick.name || name}" gagal diunduh (${String(error?.message || error).slice(0, 80)}). Tidak ada yang dikirim.` };
  }
  const scaled = await downscaleImage(image.buffer, image.mime, { maxPixels: Number(env.ANIME_MAX_PIXELS || 1280), importSharp });
  return {
    ok: true,
    buffer: scaled.buffer,
    mime: scaled.mime,
    downscaled: scaled.downscaled === true,
    note: scaled.note || null,
    category: `req:${name}`,
    name: pick.name,
    credit: `🔎 Karakter: ${pick.name || name}${pick.source ? `\nProfil: ${pick.source.toString()}` : ''}\nvia Jikan (MyAnimeList)`,
    sourceUrl: pick.source?.toString() || null,
    bytes: scaled.buffer.length,
  };
}

/**Cooldown sederhana per chat (default 20 detik) supaya server 1 GB tidak dipompa spam. */
export function checkAnimeCooldown(chatId, { env = process.env, now = Date.now() } = {}) {
  const limit = Math.max(1, Number(env.ANIME_COOLDOWN_SEC || 20)) * 1000;
  const last = Number(cooldowns.get(String(chatId)) || 0);
  const elapsed = now - last;
  if (last && elapsed < limit) return { allowed: false, waitSeconds: Math.ceil((limit - elapsed) / 1000) };
  return { allowed: true, waitSeconds: 0 };
}
export function markAnimeCooldown(chatId, { now = Date.now() } = {}) { cooldowns.set(String(chatId), now); return true; }
export function resetAnimeCooldowns() { cooldowns.clear(); }
export function resetAnimeCategoryCache() { categoryCache.value = null; categoryCache.fetchedAt = 0; }
export const ANIME_ALLOWED_HOSTS = [...ALLOWED_API_HOSTS];
export function isAllowedAnimeHost(value) { return Boolean(httpsUrl(value, ALLOWED_IMAGE_HOSTS) || httpsUrl(value, ALLOWED_API_HOSTS)); }
