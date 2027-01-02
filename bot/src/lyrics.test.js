import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSongTitle, splitTitleArtist, parseDurationSeconds, parseManualLyrics, hasTimestamps,
  lrcStamp, estimateSyncedLrc, buildLrcDoc, lrcFilename, searchLrclib, resolveLyrics,
} from './lyrics.js';

const json = rows => async () => new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } });

test('bersih-bersih judul & pemisah "Artis - Judul"', () => {
  assert.equal(cleanSongTitle('Judul Lagu (Official Video) [HD] #shorts'), 'Judul Lagu');
  assert.equal(splitTitleArtist('Noah - Tak Ada Ceritanya').artist, 'Noah');
  assert.equal(splitTitleArtist('Noah - Tak Ada Ceritanya').title, 'Tak Ada Ceritanya');
  assert.equal(splitTitleArtist('Cuma Judul').title, 'Cuma Judul');
  assert.equal(splitTitleArtist('Cuma Judul').artist, '');
});

test('parseDurationSeconds menerima format chat', () => {
  assert.equal(parseDurationSeconds('3:25'), 205);
  assert.equal(parseDurationSeconds('1:02:05'), 3725);
  assert.equal(parseDurationSeconds('215'), 215);
  assert.equal(parseDurationSeconds('3m25s'), 205);
  assert.equal(parseDurationSeconds('kosong'), null);
  assert.equal(parseDurationSeconds(''), null);
});

test('parseManualLyrics membaca baris metadata lalu sisanya jadi lirik', () => {
  const out = parseManualLyrics('judul: Lagu Aku\nartis: Arisa\ndurasi: 2:00\nbaris satu\nbaris dua\n\nbaris tiga');
  assert.equal(out.title, 'Lagu Aku');
  assert.equal(out.artist, 'Arisa');
  assert.equal(out.durationSeconds, 120);
  assert.deepEqual(out.lines.filter(Boolean), ['baris satu', 'baris dua', 'baris tiga']);
  assert.equal(parseManualLyrics('satu\ndua').title, '');
});

test('hasTimestamps + lrcStamp', () => {
  assert.equal(hasTimestamps('[00:12.40] baris\n[00:15.00] dua'), true);
  assert.equal(hasTimestamps('baris polos'), false);
  assert.equal(lrcStamp(0), '[00:00.00]');
  assert.equal(lrcStamp(75.5), '[01:15.50]');
});

test('estimateSyncedLrc membagi rata sepanjang durasi dan tidak melewati durasi', () => {
  const lrc = estimateSyncedLrc('satu\ndua\ntiga\nempat', { durationSeconds: 120 });
  const stamps = [...lrc.matchAll(/\[(\d{2}):(\d{2})\.(\d{2})\]/g)].map(m => Number(m[1]) * 60 + Number(m[2]) + Number(m[3]) / 100);
  assert.equal(stamps.length, 4);
  assert.ok(stamps[0] < stamps[1] && stamps[1] < stamps[2] && stamps[2] < stamps[3], 'urut naik');
  assert.ok(stamps[0] >= 1, 'ada jeda awal');
  assert.ok(stamps[3] < 120, 'baris terakhir tidak melewati durasi lagu');
  assert.match(lrc, /\[00:0[2-9]/);
  const noDuration = estimateSyncedLrc('satu\ndua\ntiga', {});
  assert.match(noDuration, /\[00:03\.00\]dua/);
  assert.equal(estimateSyncedLrc('   ', { durationSeconds: 60 }), '');
  assert.equal(estimateSyncedLrc('[00:01.00] sudah ada stamp', { durationSeconds: 60 }), '', 'baris bersinkron tidak dihitung ulang');
});

test('buildLrcDoc + lrcFilename', () => {
  const doc = buildLrcDoc({ title: 'Lagu A', artist: 'X', body: '[00:02.00] halo', estimated: true });
  assert.match(doc, /^# Title: Lagu A/);
  assert.match(doc, /# Artist: X/);
  assert.match(doc, /# Source: LRCLIB/);
  assert.match(doc, /# Note: ESTIMASI/);
  assert.match(doc, /\[00:02\.00\] halo/);
  assert.ok(!buildLrcDoc({ title: 'A', body: 'x', estimated: false }).includes('ESTIMASI'));
  assert.equal(lrcFilename('Judul Gampang $$$ 2'), 'Judul-Gampang-2.lrc');
  assert.equal(lrcFilename(''), 'lirik.lrc');
});

test('searchLrclib: pakai /api/get saat lengkap, sort synced + cocok judul, dan jujur saat HTTP error', async () => {
  const calls = [];
  const rows = [
    { id: 1, trackName: 'Lain Sekali', artistName: 'Orang', syncedLyrics: '[00:01.00] bukan ini' },
    { id: 2, trackName: 'Lagu Aku', artistName: 'Arisa', duration: 120, plainLyrics: 'satu\ndua', syncedLyrics: '[00:01.00] satu\n[00:04.50] dua' },
  ];
  const fetchImpl = async url => { calls.push(String(url)); return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const out = await searchLrclib({ title: 'Lagu Aku (Official Video)', artist: 'Arisa', durationSeconds: 120, fetchImpl, env: {} });
  assert.equal(out.error, undefined);
  assert.equal(out.rows[0].trackName, 'Lagu Aku', 'hasil paling cocok di depan');
  assert.ok(calls.some(url => url.includes('/api/get')), 'pencarian ketat dipakai duluan');
  assert.ok(calls.some(url => url.includes('track_name=Lagu+Aku')), 'judul bersih dikirim ke API');
  const broken = await searchLrclib({ title: 'X', fetchImpl: async () => new Response('nope', { status: 503 }), env: {} });
  assert.match(broken.error, /HTTP 503/);
  assert.deepEqual(broken.rows, []);
  assert.deepEqual((await searchLrclib({ title: '', fetchImpl: json([]), env: {} })).error, 'judul lagu tidak diketahui');
});

test('resolveLyrics: synced resmi dari LRCLIB dipakai apa adanya', async () => {
  const fetchImpl = json([{ trackName: 'Lagu Aku', artistName: 'Arisa', duration: 120, syncedLyrics: '[00:01.00] satu\n[00:04.50] dua' }]);
  const out = await resolveLyrics({ title: 'Lagu Aku', artist: 'Arisa', durationSeconds: 120, fetchImpl, env: {} });
  assert.equal(out.kind, 'synced');
  assert.equal(out.estimated, undefined);
  assert.match(out.lrc, /\[00:04\.50\] dua/);
  assert.match(out.lrc, /# Source: LRCLIB/);
  assert.equal(out.artist, 'Arisa');
});

test('resolveLyrics: hanya lirik polos -> timestamp ESTIMASI + diberi label jujur', async () => {
  const fetchImpl = json([{ trackName: 'Lagu Aku', artistName: 'Arisa', duration: 100, plainLyrics: 'satu\ndua\ntiga' }]);
  const out = await resolveLyrics({ title: 'Lagu Aku', artist: 'Arisa', fetchImpl, env: {} });
  assert.equal(out.kind, 'estimated');
  assert.equal(out.estimated, true);
  assert.match(out.lrc, /# Note: ESTIMASI/);
  assert.match(out.note, /ESTIMASI/);
  assert.equal((out.lrc.match(/\[\d{2}:\d{2}\.\d{2}\]/g) || []).length, 3);
});

test('resolveLyrics: tidak ketemu -> alasan jelas + cara lanjut, bukan diam-diam kosong', async () => {
  const out = await resolveLyrics({ title: 'Lagu Aneh Sekali', artist: 'X', fetchImpl: json([]), env: {} });
  assert.equal(out.lrc, null);
  assert.match(out.reason, /LRCLIB/);
  assert.match(out.hint, /\/lirik/);
});

test('resolveLyrics: tanpa judul (Shorts ngomong) tidak ngarang', async () => {
  let called = 0;
  const out = await resolveLyrics({ title: '', artist: '', fetchImpl: async () => { called += 1; return new Response('[]', { status: 200 }); }, env: {} });
  assert.equal(called, 0, 'tidak usah nanya API kalau judulnya tidak ada');
  assert.equal(out.lrc, null);
  assert.match(out.reason, /judul/i);
});

test('resolveLyrics: lirik yang ditempel user jadi .lrc, dan yang sudah bersinkron tidak diubah', async () => {
  const pasted = await resolveLyrics({
    plainText: 'judul: Lagu Sendiri\ndurasi: 1:00\nbaris satu\nbaris dua\nbaris tiga',
    fetchImpl: json([]), env: {},
  });
  assert.equal(pasted.kind, 'estimated');
  assert.match(pasted.lrc, /# Title: Lagu Sendiri/);
  assert.match(pasted.lrc, /# Note: ESTIMASI/);
  assert.equal((pasted.lrc.match(/\[\d{2}:\d{2}\.\d{2}\]/g) || []).length, 3);

  const stamped = await resolveLyrics({
    plainText: 'judul: Sudah Sinkron\n[00:03.20] baris a\n[00:09.00] baris b',
    fetchImpl: json([]), env: {},
  });
  assert.equal(stamped.kind, 'synced');
  assert.match(stamped.lrc, /\[00:03\.20\] baris a/);
  assert.ok(!stamped.lrc.includes('ESTIMASI'));

  assert.match((await resolveLyrics({ plainText: 'judul: X', fetchImpl: json([]), env: {} })).reason, /kosong/);
});
