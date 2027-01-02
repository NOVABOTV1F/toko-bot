import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_VIDEO_HEIGHTS, DEFAULT_VIDEO_LADDER, LOWEST_VIDEO_HEIGHT, QUALITY_PRESETS,
  videoMaxHeight, nearestHeight, estimateVideoBytes, fittingHeights, hdMergedSelector,
  downgradeHeights, parseQualityHint, formatDuration, formatMb, qualityLabel, mediaInfoLine,
  maxSecondsForHeight, oversizedVideoNotice,
} from './download-quality.js';

test('tangga kualitas: ada 240p dan 144p, bukan 260p', () => {
  assert.ok(ALL_VIDEO_HEIGHTS.includes(240) && ALL_VIDEO_HEIGHTS.includes(144));
  assert.ok(!ALL_VIDEO_HEIGHTS.includes(260), '260p memang tidak ada di YouTube/TikTok');
  assert.equal(LOWEST_VIDEO_HEIGHT, 144);
  assert.ok(DEFAULT_VIDEO_LADDER.at(-1) === 144, 'tangga otomatis turun sampai 144p');
});

test('nearestHeight memetakan angka user ke tinggi yang benar-benar ada', () => {
  assert.equal(nearestHeight(260), 240);
  assert.equal(nearestHeight(300), 360);
  assert.equal(nearestHeight('150'), 144);
  assert.equal(nearestHeight(1080), 1080);
  assert.equal(nearestHeight(0), null);
  assert.equal(nearestHeight('abc'), null);
});

test('parseQualityHint: dukung 240p/144p, hemat/low, dan snap angka aneh (260)', () => {
  assert.deepEqual(parseQualityHint('240p'), { source: '', requestedHeight: 240, hint: '240p', snappedFrom: null });
  assert.equal(parseQualityHint('144 https://x.com/a').requestedHeight, 144);
  assert.equal(parseQualityHint('144 https://x.com/a').source, 'https://x.com/a');
  const snapped = parseQualityHint('260p https://x.com/a');
  assert.equal(snapped.requestedHeight, 240, '260p dipetakan ke 240p');
  assert.equal(snapped.snappedFrom, 260, 'asal token disimpan supaya bisa dijelaskan ke user');
  assert.equal(snapped.source, 'https://x.com/a');
  assert.equal(parseQualityHint('hemat https://x.com/a').requestedHeight, 144);
  assert.equal(parseQualityHint('low https://x.com/a').requestedHeight, 240);
  assert.equal(parseQualityHint('hd https://x.com/a').requestedHeight, QUALITY_PRESETS.hd);
});

test('parseQualityHint tidak menganggap angka di dalam URL sebagai kualitas', () => {
  const out = parseQualityHint('https://youtu.be/480');
  assert.equal(out.requestedHeight, null);
  assert.equal(out.source, 'https://youtu.be/480');
  assert.equal(parseQualityHint('').source, '');
  assert.equal(parseQualityHint('halo https://x.com/a').requestedHeight, null);
  assert.equal(parseQualityHint('halo https://x.com/a').source, 'halo https://x.com/a');
});

test('videoMaxHeight membulatkan ke tinggi dikenal dan tidak di bawah 144', () => {
  assert.equal(videoMaxHeight({}), 1080);
  assert.equal(videoMaxHeight({ VIDEO_MAX_HEIGHT: '720' }), 720);
  assert.equal(videoMaxHeight({ VIDEO_MAX_HEIGHT: '260' }), 240);
  assert.equal(videoMaxHeight({ VIDEO_MAX_HEIGHT: '60' }), 144, 'tidak ada yang lebih kecil dari 144p');
  assert.equal(videoMaxHeight({ VIDEO_MAX_HEIGHT: 'garbage' }, 480), 480);
});

test('estimateVideoBytes + fittingHeights: video panjang dapat jaring 144p', () => {
  // 25 menit: 240p sudah ~75 MB (tidak muat 47 MB), 144p ~43 MB (muat) -> tangga wajib turun sampai 144.
  const heights = fittingHeights({ durationSeconds: 1500, fitBytes: 47 * 1024 * 1024, maxHeight: 1080 });
  assert.deepEqual(heights, [144]);
  assert.ok(!heights.includes(1080), '1080p untuk 25 menit jelas tidak akan muat dikirim');
  const short = fittingHeights({ durationSeconds: 200, fitBytes: 47 * 1024 * 1024, maxHeight: 1080 });
  assert.equal(short[0], 720, 'video 3 menit: 720p masih masuk akal, 1080p tidak muat dikirim');
  assert.equal(fittingHeights({ durationSeconds: 40, fitBytes: 47 * 1024 * 1024, maxHeight: 1080 })[0], 1080, 'Shorts 40 detik boleh langsung 1080p');
  assert.ok(short.includes(720) && short.includes(144));
  assert.deepEqual(short, [...short].sort((a, b) => b - a), 'urut dari tertinggi');
  assert.equal(fittingHeights({ durationSeconds: null, fitBytes: 1024 }).length, 0, 'tanpa durasi = jangan ngarang');
  assert.equal(fittingHeights({ durationSeconds: 10, fitBytes: 0 }).length, 0);
  const small = estimateVideoBytes(60, 144), big = estimateVideoBytes(60, 1080);
  assert.ok(small < big && small > 0);
});

test('hdMergedSelector memakai height<= sesuai batas, bukan angka mentah', () => {
  assert.equal(hdMergedSelector(720), 'bv*[ext=mp4][height<=720]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]');
  assert.match(hdMergedSelector(null), /height<=1080/);
});

test('downgradeHeights: selalu menyertakan 240 dan 144 di bawah titik awal', () => {
  const list = downgradeHeights(480);
  assert.deepEqual(list, [360, 240, 144]);
  assert.ok(downgradeHeights(null).includes(144), 'fallback tanpa tinggi = tangga panjang');
  assert.deepEqual(downgradeHeights(144), [720, 480, 360, 240, 144].filter(h => h < 144), '144p = sudah paling bawah');
});

test('formatDuration + qualityLabel + mediaInfoLine menampilkan durasi ke user', () => {
  assert.equal(formatDuration(40), '0:40');
  assert.equal(formatDuration(3725), '1:02:05');
  assert.equal(formatDuration(0), '');
  assert.equal(qualityLabel({ resolution: '1920x1080' }), '1080p');
  assert.equal(qualityLabel({ resolution: '1080x1920' }), '1080p', 'Shorts vertikal dihitung dari sisi terpendek');
  assert.equal(qualityLabel({ height: 144 }), '144p');
  const line = mediaInfoLine({ title: 'Judul Lagu', durationSeconds: 213, resolution: '1280x720', sizeBytes: 12 * 1024 * 1024 });
  assert.match(line, /Judul Lagu/);
  assert.match(line, /3:33/);
  assert.match(line, /720p/);
  assert.match(line, /12\.0 MB/);
  assert.match(line, /MP4/);
  assert.match(mediaInfoLine({ kind: 'mp3' }), /MP3/);
  assert.equal(formatMb(1024 * 1024), '1.0');
});

test('maxSecondsForHeight + oversizedVideoNotice jujur soal 144p', () => {
  const seconds = maxSecondsForHeight({ fitBytes: 47 * 1024 * 1024 });
  assert.ok(seconds > 1500, '144p harus bisa menampung video jauh lebih panjang daripada 240p');
  assert.ok(seconds > maxSecondsForHeight({ fitBytes: 47 * 1024 * 1024, height: 240 }), '144p lebih panjang daripada 240p');
  const notice = oversizedVideoNotice({ durationSeconds: 3 * 3600, fitBytes: 47 * 1024 * 1024 });
  assert.ok(notice, '3 jam pasti tidak muat');
  assert.match(notice, /144p/);
  assert.match(notice, /\/mp3/);
  assert.equal(oversizedVideoNotice({ durationSeconds: 40, fitBytes: 47 * 1024 * 1024 }), null, 'video pendek tidak perlu panik');
  assert.equal(oversizedVideoNotice({ durationSeconds: null, fitBytes: 47 * 1024 * 1024 }), null);
  // 1 jam: bahkan 144p tidak muat -> fittingHeights kosong, precheck yang bicara (jujur, bukan nyoba buta).
  assert.deepEqual(fittingHeights({ durationSeconds: 3600, fitBytes: 47 * 1024 * 1024, maxHeight: 1080 }), []);
  assert.ok(oversizedVideoNotice({ durationSeconds: 3600, fitBytes: 47 * 1024 * 1024 }));
});
