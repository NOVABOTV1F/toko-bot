import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaReadiness, formatMediaReadiness } from './media-readiness.js';

// Semua probe disuntik: tes tidak pernah memanggil shell betulan.
// probeImpl dipakai sinkron oleh mediaReadiness (sama seperti defaultProbe).
const prober = table => (command) => {
  const key = String(command);
  const hit = table[key] ?? Object.entries(table).find(([name]) => key.includes(name))?.[1];
  if (!hit) return { ok: false, code: 'not-found', detail: 'sh: 1: not found' };
  return { ok: true, detail: hit };
};

const GOOD = { 'yt-dlp': '2025.10.14', ffmpeg: 'ffmpeg version 6.1', ffprobe: 'ffprobe version 6.1' };
const goodProbe = prober(GOOD);

test('semua alat ada: laporan menyatakan siap tanpa menyebut rahasia', async () => {
  const report = await mediaReadiness({ env: {}, probeImpl: goodProbe, registeredCount: 3 });
  assert.equal(report.ok, true, JSON.stringify(report.missing));
  assert.deepEqual(report.missing, []);
  const text = formatMediaReadiness(report);
  assert.match(text, /KESIAPAN DOWNLOADER/);
  assert.match(text, /yt-dlp: 2025\.10\.14/);
  assert.match(text, /3 pengguna aktif/);
  assert.match(text, /MP3 maks 80 MB \(1440 menit\)/, 'default MP3: 80 MB, durasi bebas harus terlihat');
  assert.match(text, /MP4 maks 180 MB/, 'default MP4 180 MB harus terlihat');
  assert.match(text, /kirim 50 MB/, 'batas kirim Telegram 50 MB harus dibedakan dari target 200 MB');
});

test('ffmpeg hilang ditandai jelas + saran pemasangan, bukan pura-pura bisa', async () => {
  const brokenProbe = prober({ 'yt-dlp': GOOD['yt-dlp'], ffprobe: GOOD.ffprobe });
  const report = await mediaReadiness({ env: {}, probeImpl: brokenProbe });
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, ['ffmpeg']);
  const text = formatMediaReadiness(report);
  assert.match(text, /❌ ffmpeg: tidak jalan/);
  assert.match(text, /install-tools\.sh --install|apt install ffmpeg/);
});

test('flag hanya menampilkan NAMA variabel dan status terisi/kosong', async () => {
  const text = formatMediaReadiness(await mediaReadiness({
    env: { OWNER_NUMBER: '6281234567890', BOT_PREFIX: '#', BOT_MODE: 'private' },
    probeImpl: goodProbe,
  }));
  assert.match(text, /OWNER_NUMBER: terisi/);
  assert.doesNotMatch(text, /6281234567890/, 'nomor owner tidak boleh dicetak');
  assert.match(text, /prefix #/);

  const empty = formatMediaReadiness(await mediaReadiness({ env: { OWNER_NUMBER: '' }, probeImpl: goodProbe }));
  assert.match(empty, /OWNER_NUMBER: KOSONG/);
});

test('batas aktif ikut dilaporkan supaya kegagalan tidak misterius', async () => {
  const report = await mediaReadiness({
    env: { MP3_MAX_DURATION_MIN: '25', MP3_MAX_MB: '60', MP4_MAX_MB: '150', TELEGRAM_SEND_LIMIT_MB: '40', RESOURCE_MAX_QUEUED_JOBS: '3' },
    probeImpl: goodProbe,
  });
  const text = formatMediaReadiness(report);
  assert.match(text, /antrean maks 3/);
  assert.match(text, /MP3 maks 60 MB \(25 menit\)/);
  assert.match(text, /MP4 maks 150 MB/);
  assert.match(text, /kirim 40 MB/);
  assert.match(text, /\(25 menit\)/, 'durasi maksimal MP3 custom harus terbaca');
  assert.equal(report.limits.maxActiveJobs, 1, 'server 1 GB RAM: tetap satu worker');
});

test('SMOKE_TEST_MODE terbaca di laporan (batas kecil, bukan hasil nyata)', async () => {
  const text = formatMediaReadiness(await mediaReadiness({ env: { SMOKE_TEST_MODE: '1' }, probeImpl: goodProbe }));
  assert.match(text, /SMOKE_TEST_MODE aktif/);
});

test('ruang disk tidak terbaca tidak membuat laporan error', async () => {
  const report = await mediaReadiness({ env: {}, probeImpl: goodProbe, rootDir: '/path-yang-tidak-ada-xyz' });
  const text = formatMediaReadiness(report);
  assert.match(text, /Disk kosong: (tidak terbaca|[\d.]+ MB)/);
  assert.equal(typeof report.ok, 'boolean');
});
