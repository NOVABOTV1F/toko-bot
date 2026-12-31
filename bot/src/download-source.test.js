import test from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeUrl, resolveDownloadSource } from './download-source.js';

const rows = [{ id: 'dQw4w9WgXcQ', title: 'Contoh Lagu', channel: 'Artis' }];

test('judul lagu diubah ke tautan video teratas, bukan ditolak sebagai URL tidak valid', async () => {
  let seen = null;
  const out = await resolveDownloadSource('cuaca cerah marcell', { youtubeSearchImpl: async (q, limit) => { seen = { q, limit }; return rows; } });
  assert.equal(out.ok, true);
  assert.equal(out.kind, 'search');
  assert.equal(out.source, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(out.title, 'Contoh Lagu');
  assert.equal(seen.q, 'cuaca cerah marcell');
  assert.equal(seen.limit, 5);
});

test('tautan valid lolos tanpa pencarian, host tidak didukung dan Community Post diberi alasan jelas', async () => {
  const ok = await resolveDownloadSource('https://youtu.be/dQw4w9WgXcQ', { youtubeSearchImpl: async () => { throw new Error('tidak boleh dipanggil'); } });
  assert.deepEqual({ ok: ok.ok, kind: ok.kind, source: ok.source }, { ok: true, kind: 'url', source: 'https://youtu.be/dQw4w9WgXcQ' });
  const host = await resolveDownloadSource('https://example.com/video/123', { youtubeSearchImpl: async () => rows });
  assert.equal(host.ok, false);
  assert.match(host.error, /Host yang didukung/i);
  const post = await resolveDownloadSource('https://www.youtube.com/post/shr-abc', { youtubeSearchImpl: async () => rows });
  assert.equal(post.ok, false);
  assert.match(post.error, /Community Post/i);
});

test('input kosong, hasil pencarian kosong, dan kegagalan pencarian diberi pesan jujur tanpa klaim berhasil', async () => {
  const empty = await resolveDownloadSource('   ', { youtubeSearchImpl: async () => rows });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /judul lagu atau tempel tautan/i);
  const none = await resolveDownloadSource('lagu tak dikenal xyz', { youtubeSearchImpl: async () => [] });
  assert.equal(none.ok, false);
  assert.match(none.error, /Tidak ada hasil YouTube/i);
  const broken = await resolveDownloadSource('lagu', { youtubeSearchImpl: async () => { throw new Error('fetch failed'); } });
  assert.equal(broken.ok, false);
  assert.match(broken.error, /Pencarian kata kunci gagal/i);
});

test('looksLikeUrl hanya menerima tautanhttp(s) penuh', () => {
  assert.equal(looksLikeUrl('https://youtube.com/watch?v=1234567'), true);
  assert.equal(looksLikeUrl('youtube.com/watch?v=1234567'), false);
  assert.equal(looksLikeUrl('judul lagu'), false);
});
