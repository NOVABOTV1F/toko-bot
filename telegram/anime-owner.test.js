import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANIME_ALLOWED_HOSTS, checkAnimeCooldown, downscaleImage, fetchAnimeByName,
  fetchCategoryAnime, isAllowedAnimeHost, listAnimeCategories, markAnimeCooldown, resetAnimeCooldowns, resetAnimeCategoryCache,
} from './anime-owner.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const json = body => ({ ok: true, status: 200, headers: { get: key => (key.toLowerCase() === 'content-type' ? 'application/json' : '') }, json: async () => body, arrayBuffer: async () => new Uint8Array(body ? 10 : 0) } );
const image = (buffer = PNG, type = 'image/png') => ({ ok: true, status: 200, headers: { get: key => (key.toLowerCase() === 'content-type' ? type : '') }, arrayBuffer: async () => buffer });

const endpoints = { results: null, data: null };

function stubFetch({ endpointsBody, waifuBody, imageUrl, imageBuffer, failImage = false, failApi = false, recorded = [] }) {
  return async url => {
    const u = new URL(url);
    recorded.push(url);
    assert.ok(['nekos.best', 'api.jikan.moe'].includes(u.hostname), `host asing ditolak: ${u.hostname}`);
    if (failApi) return { ok: false, status: 502, headers: { get: () => '' }, json: async () => ({}) };
    if (u.pathname.endsWith('/endpoints')) return json(endpointsBody || Object.fromEntries(['waifu', 'neko', 'hug'].map(name => [name, { format: 'gif' }])));
    if (u.pathname === '/api/v2/waifu') return json(waifuBody || { results: [{ artist_name: 'maru', artist_href: 'https://twitter.com/maru', source_url: 'https://twitter.com/maru/status/1', url: imageUrl || 'https://nekos.best/api/v2/waifu/abc.png', dimensions: { width: 2048, height: 4096 } }] });
    if (u.pathname === '/api/v2/pict' || u.pathname === '/api/v2/gambar') return json({ results: [{ artist_name: 'x', url: imageUrl || 'https://nekos.best/api/v2/waifu/abc.png' }] });
    if (failImage) return { ok: false, status: 404, headers: { get: () => '' }, arrayBuffer: async () => new Uint8Array(0) };
    return image(imageBuffer);
  };
}

test('kategori nekos.best: foto dikirim dengan kredit artist + sumber (tanpa file sisa)', async () => {
  const result = await fetchCategoryAnime({ category: 'waifu', fetchImpl: stubFetch({}), env: {}, importSharp: async () => ({ default: null }) });
  assert.equal(result.ok, true);
  assert.ok(result.buffer.length > 0);
  assert.match(result.credit, /Artist: maru/);
  assert.match(result.credit, /twitter\.com\/maru/);
  assert.match(result.credit, /via nekos\.best/);
  assert.equal(result.category, 'waifu');
});

test('kategori tidak dikenal + sumber mati dijawab jujur, bukan klaim berhasil', async () => {
  const unknown = await fetchCategoryAnime({ category: 'pinterest', fetchImpl: stubFetch({}), env: {} });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /tidak ada di sumber/);
  const offline = await fetchCategoryAnime({ category: 'waifu', fetchImpl: stubFetch({ failApi: true }), env: {} });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /tidak dapat dihubungi/);
  const empty = await fetchCategoryAnime({ category: 'waifu', fetchImpl: stubFetch({ waifuBody: { results: [] } }), env: {} });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /tidak mengirim hasil/);
  assert.equal(endpoints.results, null);
});

test('gambar dari host asing atau gagal unduh tidak pernah dianggap berhasil', async () => {
  const foreign = await fetchCategoryAnime({ category: 'waifu', fetchImpl: stubFetch({ imageUrl: 'https://evil.example.com/a.png' }), env: {} });
  assert.equal(foreign.ok, false);
  assert.match(foreign.error, /tidak diizinkan/);
  const broken = await fetchCategoryAnime({ category: 'waifu', fetchImpl: stubFetch({ failImage: true }), env: {} });
  assert.equal(broken.ok, false);
  assert.match(broken.error, /Foto gagal diunduh/);
  const huge = await fetchCategoryAnime({ category: 'waifu', fetchImpl: stubFetch({ imageBuffer: Buffer.alloc(9 * 1024 * 1024) }), env: { ANIME_MAX_IMAGE_MB: '6' } });
  assert.equal(huge.ok, false, 'gambar melebihi plafon ditolak');
  assert.ok(!isAllowedAnimeHost('http://nekos.best/a.png'), 'http biasa ditolak');
  assert.ok(!isAllowedAnimeHost('https://i.pinimg.com/1234.png'), 'Pinterest tidak diizinkan');
  assert.ok(ANIME_ALLOWED_HOSTS.includes('nekos.best'));
});

test('resize memakai sharp kalau tersedia; GIF dan sharp-absen dilewati tanpa pura-pura', async () => {
  const fakeSharp = () => {
    const chain = {
      metadata: async () => ({ width: 2048, height: 4096 }),
      resize: () => chain,
      jpeg: () => chain,
      toBuffer: async () => Buffer.from('kecil'),
    };
    return chain;
  };
  const sharpStub = async () => ({ default: () => fakeSharp() });
  const resized = await downscaleImage(Buffer.alloc(100), 'image/png', { maxPixels: 1280, importSharp: () => Promise.resolve({ default: () => fakeSharp() }) });
  assert.equal(resized.downscaled, true);
  assert.equal(resized.mime, 'image/jpeg');
  assert.equal(resized.buffer.toString(), 'kecil');
  const gif = await downscaleImage(Buffer.alloc(100), 'image/gif', { importSharp: sharpStub });
  assert.equal(gif.downscaled, false, 'animasi GIF tidak di-resize paksa');
  const noSharp = await downscaleImage(Buffer.alloc(100), 'image/png', { importSharp: async () => { throw new Error('sharp tidak terpasang'); } });
  assert.equal(noSharp.downscaled, false);
  assert.match(noSharp.note, /sharp tidak tersedia/);
});

test('cari nama karakter: tidak ditemukan dan gagal unduh dijawab jelas', async () => {
  const notFound = await fetchAnimeByName({ query: 'Nobody', fetchImpl: async url => { const u = new URL(url); assert.equal(u.hostname, 'api.jikan.moe'); return json({ data: [] }); }, env: {} });
  assert.equal(notFound.ok, false);
  assert.match(notFound.error, /tidak ditemukan/);
  const offline = await fetchAnimeByName({ query: 'Sayuri', fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); }, env: {} });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /tidak bisa dihubungi dari server/);
  const short = await fetchAnimeByName({ query: 'a', fetchImpl: async () => json({}), env: {} });
  assert.equal(short.ok, false);
  assert.match(short.error, /Kirim nama karakter/);
  const ok = await fetchAnimeByName({
    query: 'Sayuri',
    env: {},
    importSharp: async () => ({ default: null }),
    fetchImpl: async url => {
      const u = new URL(url);
      if (u.hostname === 'api.jikan.moe') return json({ data: [{ name: 'Ohnishi Sayuri', url: 'https://api.jikan.moe/v4/characters/1', images: { jpg: { image_url: 'https://cdn.mangopipe.com/x.jpg' } } }] });
      assert.equal(u.hostname, 'cdn.mangopipe.com');
      return image();
    },
  });
  assert.equal(ok.ok, true);
  assert.match(ok.credit, /Ohnishi Sayuri/);
  assert.match(ok.credit, /via Jikan/);
});

test('cooldown membatasi request beruntun per chat', () => {
  resetAnimeCooldowns();
  const env = { ANIME_COOLDOWN_SEC: '30' };
  const now = Date.parse('2027-01-01T10:00:00.000Z');
  assert.equal(checkAnimeCooldown('555', { env, now }).allowed, true);
  markAnimeCooldown('555', { now });
  const blocked = checkAnimeCooldown('555', { env, now: now + 10000 });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.waitSeconds, 20);
  assert.equal(checkAnimeCooldown('555', { env, now: now + 31000 }).allowed, true, 'setelah cooldown boleh lagi');
  assert.equal(checkAnimeCooldown('556', { env, now: now + 1000 }).allowed, true, 'chat lain tidak ikut terkena');
  resetAnimeCooldowns();
});

test('daftar kategori ikut cache dan tetap tersedia saat sumber mati', async () => {
  resetAnimeCategoryCache();
  const base = Date.now();
  const first = await listAnimeCategories({ fetchImpl: stubFetch({ endpointsBody: { neko: { format: 'gif' }, waifu: { format: 'gif' }, cry: { format: 'gif' } } }), env: {}, now: base });
  assert.deepEqual(first, ['neko', 'waifu', 'cry']);
  const cached = await listAnimeCategories({ fetchImpl: async () => { throw new Error('offline'); }, env: {}, now: base + 1000 });
  assert.deepEqual(cached, ['neko', 'waifu', 'cry'], 'cache 6 jam dipakai tanpa memanggil ulang');
  const dead = await listAnimeCategories({ fetchImpl: async () => { throw new Error('offline'); }, env: {}, now: base + 7 * 60 * 60 * 1000 });
  assert.ok(dead.length > 0 && dead.includes('neko'), 'cache kadaluarsa tetap dipakai sebagai fallback saat sumber mati');
  resetAnimeCategoryCache();
});
