import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { audioQualityForDuration, classifyDownloadFailure, deleteDownloadedFile, downloadLocalMp3, downloadLocalVideo, friendlyDownloadFailure } from './local-downloader.js';

test('local downloader reports installation instructions when yt-dlp is absent', async () => {
  await assert.rejects(downloadLocalMp3('https://youtu.be/abc', { env: { YT_DLP_PATH: '/no/such/aria-yt-dlp' } }), /install-tools\.sh --install/);
});

test('local downloader rejects a host outside the downloader allowlist', async () => {
  await assert.rejects(downloadLocalVideo('https://example.com/video'), /Host yang didukung/);
});

test('YouTube Shorts-style video URL uses Node JS runtime, tries format fallbacks, and removes temp files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const execImpl = async (_bin, args) => {
    calls.push(args);
    if (calls.length < 4) throw Object.assign(new Error('format unavailable'), { stderr: 'ERROR: Requested format is not available' });
    const output = args[args.indexOf('-o') + 1].replace('%(id)s.%(ext)s', 'legal-sample.mp4');
    await fs.writeFile(output, Buffer.from('public-safe sample'));
    return { stdout: `${output}\n` };
  };
  const result = await downloadLocalVideo('https://www.youtube.com/shorts/abc', { execImpl, rootDir: root, env: {} });
  assert.equal(result.mime, 'video/mp4');
  assert.equal(result.buffer.toString(), 'public-safe sample');
  assert.equal(calls.length, 4);
  for (const args of calls) {
    const runtime = args.indexOf('--js-runtimes');
    assert.notEqual(runtime, -1);
    assert.equal(args[runtime + 1], 'node');
  }
  assert.equal(calls[0][calls[0].indexOf('-f') + 1], 'best[ext=mp4]/best');
  assert.equal(calls[1][calls[1].indexOf('-f') + 1], 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]');
  assert.equal(calls[2][calls[2].indexOf('-f') + 1], 'bv*+ba/b');
  assert.equal(calls[3][calls[3].indexOf('-f') + 1], 'b');
  assert.ok(calls.every(args => Number(args[args.indexOf('--max-filesize') + 1]) === 50 * 1024 * 1024), 'jalur Telegram memakai batas standar 50 MB');
  assert.deepEqual(await fs.readdir(root), []);
});

test('local audio uses a best-premerged fallback and cleans up failed temporary files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-fail-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const execImpl = async (_bin, args) => { calls.push(args); throw Object.assign(new Error('format unavailable'), { stderr: 'ERROR: Requested format is not available' }); };
  await assert.rejects(downloadLocalMp3('https://youtube.com/watch?v=abc', { execImpl, rootDir: root, env: {} }), /Requested format is not available sudah dicoba|tidak tersedia/);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map(args => args[args.indexOf('-f') + 1]), ['bestaudio/best', 'ba/b', 'b']);
  assert.ok(calls.every(args => args.includes('--js-runtimes') && args.includes('node')));
  assert.deepEqual(await fs.readdir(root), []);
});

test('local downloader explains that a YouTube Community Post needs its embedded video link', async () => {
  let called = false;
  await assert.rejects(
    downloadLocalVideo('https://www.youtube.com/post/UgkxExample?si=tracking', { execImpl: async () => { called = true; }, env: {} }),
    /Community Post bukan tautan video langsung.*\/watch.*\/shorts/,
  );
  assert.equal(called, false);
});

test('semua format fallback gagal dijelaskan sebagai format tidak tersedia, bukan kesalahan umum', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-format-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const execImpl = async (_bin, args) => { throw Object.assign(new Error('fail'), { stderr: 'ERROR: Requested format is not available' }); };
  await assert.rejects(downloadLocalVideo('https://youtu.be/abc', { execImpl, rootDir: root, env: {} }), /semua format fallback yt-dlp sudah dicoba/);
  assert.deepEqual(await fs.readdir(root), []);
});

test('MP3 yang durasinya melewati batas dibatalkan, dibersihkan, dan owner diberi tahu', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-cap-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let execCalls = 0, notified = [];
  const execImpl = async () => { execCalls += 1; throw new Error('tidak boleh diunduh'); };
  const probeImpl = async () => ({ durationSeconds: 71 * 60, title: 'Lagu marathon', sizeBytes: null });
  await assert.rejects(
    downloadLocalMp3('https://youtu.be/long', {
      execImpl, probeImpl, rootDir: root, env: { MP3_MAX_DURATION_MIN: '70' },
      onDurationBlocked: info => { notified.push(info); return Promise.resolve(); },
    }),
    /Durasi sumber 71 menit melewati batas MP3 70 menit/,
  );
  assert.equal(execCalls, 0, 'unduhan dibatalkan sebelum yt-dlp menarik stream');
  assert.equal(notified.length, 1);
  assert.equal(notified[0].limitMinutes, 70);
  assert.deepEqual(await fs.readdir(root), [], 'file sementara dibersihkan');
});

test('metadata probe yang gagal tidak menghentikan unduhan dan hasil melaporkan batas kirim', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-meta-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const execImpl = async (_bin, args) => {
    const output = args[args.indexOf('-o') + 1].replace('%(id)s.%(ext)s', 'lagu.mp3');
    await fs.writeFile(output, Buffer.alloc(1024));
    return { stdout: `${output}\n` };
  };
  const result = await downloadLocalMp3('https://youtu.be/ok', { execImpl, rootDir: root, env: {}, probeImpl: async () => { throw new Error('probe gagal'); } });
  assert.equal(result.mime, 'audio/mpeg');
  assert.equal(result.durationSeconds, null);
  assert.equal(result.exceedsSendLimit, false);
  assert.match(result.sendLimitNotice, /batas kirim bot 50 MB/);
});

test('MP3 memakai batas ukuran 80 MB (bukan 200 MB) dan durasi panjang tidak ditolak lagi', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-mp3cap-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const execImpl = async (_bin, args) => {
    calls.push(args);
    const output = args[args.indexOf('-o') + 1].replace('%(id)s.%(ext)s', 'lagu.mp3');
    await fs.writeFile(output, Buffer.alloc(2048));
    return { stdout: `${output}\n` };
  };
  const probeImpl = async () => ({ durationSeconds: 3 * 3600, title: 'Podcast 3 jam', sizeBytes: null });
  const result = await downloadLocalMp3('https://youtu.be/podcast', { execImpl, probeImpl, rootDir: root, env: {} });
  assert.equal(result.mime, 'audio/mpeg');
  assert.equal(result.durationSeconds, 3 * 3600, 'durasi 3 jam tidak dibatalkan (batas lama 70 menit sudah dicabut)');
  assert.ok(calls.every(args => Number(args[args.indexOf('--max-filesize') + 1]) === 80 * 1024 * 1024), 'batas file MP3 mengikuti target 80 MB');
  const quality = Number(String(calls[0][calls[0].indexOf('--audio-quality') + 1]).replace('K', ''));
  assert.ok(quality < 128, `bitrate otomatis diturunkan agar muat dikirim (dapat ${quality}K)`);
  assert.match(result.qualityNote, /Bitrate dipilih/);
  assert.equal(result.exceedsSendLimit, false);
});

test('durasi MP3 yang tidak mungkin muat bahkan dengan bitrate rendah diberi batas jujur', () => {
  // 8 jam butuh di bawah 13 Kbps untuk masuk 47 MB -> tidak layak, jadi tidak dipaksakan.
  assert.equal(audioQualityForDuration(8 * 3600, 47 * 1024 * 1024), null);
  assert.equal(audioQualityForDuration(3 * 3600, 47 * 1024 * 1024), '32K');
  assert.equal(audioQualityForDuration(30 * 60, 47 * 1024 * 1024), '192K', 'durasi pendek punya ruang bitrate lebih tinggi, tapi tidak dipakai karena default 128K');
  assert.equal(audioQualityForDuration(null, 0), null);
  assert.equal(audioQualityForDuration(null, 47 * 1024 * 1024), null);
});

test('Telegram: MP4 49 MB tidak dikirim mentah, kualitas diturunkan sampai muat dan versi besar diarsipkan', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-ladder-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const execImpl = async (_bin, args) => {
    calls.push(args);
    const selector = args[args.indexOf('-f') + 1];
    const output = args[args.indexOf('-o') + 1].replace('%(id)s.%(ext)s', 'clip.mp4');
    const bytes = selector.includes('height<=') ? 1200 : 49 * 1024 * 1024;
    await fs.writeFile(output, Buffer.alloc(bytes, 1));
    return { stdout: `${output}\n` };
  };
  const result = await downloadLocalVideo('https://youtu.be/big', { execImpl, rootDir: root, env: {} });
  assert.equal(result.buffer.length, 1200, 'yang dimuat ke memori hanyalah versi yang muat dikirim');
  assert.equal(result.exceedsSendLimit, false);
  assert.match(result.qualityNote, /Kualitas diturunkan ke 720p/);
  assert.equal(result.archivedSizeBytes, 49 * 1024 * 1024, 'file besar tetap tercatat supaya user bisa menghapusnya');
  assert.ok(result.archivedPath && result.archivedPath.startsWith(path.join(root, 'outbox')), 'arsip berada di bawah folder unduhan');
  assert.ok(calls.some(args => String(args[args.indexOf('-f') + 1]).includes('height<=720')), 'tangga kualitas 720p dicoba');
  assert.ok(calls.every(args => Number(args[args.indexOf('--max-filesize') + 1]) === 50 * 1024 * 1024), 'jalur Telegram membatasi unduhan pada 50 MB');
});

test('Telegram: MP4 yang tidak muat di batas standar 50 MB dilaporkan gagal, tidak pura-pura sukses', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-tg-oversize-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sizes = [];
  const execImpl = async (_bin, args) => {
    const output = args[args.indexOf('-o') + 1].replace('%(id)s.%(ext)s', 'besar.mp4');
    await fs.writeFile(output, Buffer.alloc(60 * 1024 * 1024, 7));
    sizes.push(Number(args[args.indexOf('--max-filesize') + 1]));
    return { stdout: `${output}\n` };
  };
  await assert.rejects(
    downloadLocalVideo('https://youtu.be/huge', { execImpl, rootDir: root, env: { VIDEO_AUTO_DOWNGRADE: '0' } }),
    /muat di batas Telegram 50 MB/,
  );
  assert.ok(sizes.every(size => size === 50 * 1024 * 1024), 'tidak ada percobaan unduhan video Telegram di atas 50 MB');
  assert.deepEqual(await fs.readdir(root), [], 'tidak ada file sisa yang menumpuk di disk');
});

test('Telegram: MP3 60 MB tetap diarsipkan di server tanpa dimuat ke RAM', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-keep-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const execImpl = async (_bin, args) => {
    const output = args[args.indexOf('-o') + 1].replace('%(id)s.%(ext)s', 'besar.mp3');
    await fs.writeFile(output, Buffer.alloc(60 * 1024 * 1024, 7));
    return { stdout: `${output}\n` };
  };
  const result = await downloadLocalMp3('https://youtu.be/lama', { execImpl, rootDir: root, env: { MP3_AUTO_BITRATE: '0' } });
  assert.equal(result.buffer, null, 'file di atas batas kirim tidak pernah dibaca ke RAM');
  assert.equal(result.exceedsSendLimit, true);
  assert.equal(result.outboxPath, result.archivedPath);
  assert.match(result.sendLimitNotice, /melebihi batas kirim bot Telegram 50 MB/);
  assert.ok(result.archivedPath.startsWith(path.join(root, 'outbox')), 'arsip berada di folder unduhan');
  const left = await fs.readdir(root);
  assert.deepEqual(left, ['outbox'], 'hanya arsip yang tersisa, direktori kerja dibersihkan');
});

test('WhatsApp: MP4 60 MB dikirim apa adanya (target longgar 180 MB, tanpa arsip)', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-wa-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const execImpl = async (_bin, args) => {
    calls.push(args);
    const output = args[args.indexOf('-o') + 1].replace('%(id)s.%(ext)s', 'clip.mp4');
    await fs.writeFile(output, Buffer.alloc(60 * 1024 * 1024, 9));
    return { stdout: `${output}\n` };
  };
  const result = await downloadLocalVideo('https://youtu.be/big', { execImpl, rootDir: root, env: {}, channel: 'whatsapp' });
  assert.ok(calls.every(args => Number(args[args.indexOf('--max-filesize') + 1]) === 180 * 1024 * 1024), 'jalur WhatsApp memakai target 180 MB');
  assert.equal(result.buffer.length, 60 * 1024 * 1024, 'video besar tetap utuh untuk dikirim lewat WhatsApp');
  assert.equal(result.exceedsSendLimit, false);
  assert.equal(result.archivedPath, null, 'tidak ada arsip karena file bisa dikirim');
  assert.ok(!calls.some(args => String(args[args.indexOf('-f') + 1]).includes('height<=')), 'kualitas tidak diturunkan paksa di jalur WhatsApp');
});
test('hapus file unduhan: hanya file di dalam folder unduhan, konfigurasi ditolak', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-del-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'hasil.mp3');
  await fs.writeFile(file, Buffer.alloc(2048));
  const ok = await deleteDownloadedFile(file, { rootDir: root });
  assert.equal(ok.removed, true);
  assert.equal(ok.freedBytes, 2048);
  assert.equal(await fs.stat(file).then(() => true, () => false), false, 'file hilang permanen');
  const outside = path.join(os.tmpdir(), 'jangan-hapus.mp4');
  await fs.writeFile(outside, Buffer.alloc(10));
  await assert.rejects(deleteDownloadedFile(outside, { rootDir: root }), /di luar folder unduhan/);
  await assert.rejects(deleteDownloadedFile(path.join(root, '..', 'data', 'telegram-store.json'), { rootDir: path.join(root, 'downloads') }), /di luar folder unduhan/);
  await assert.rejects(deleteDownloadedFile(path.join(root, '.env'), { rootDir: root }), /ditolak|tidak boleh dihapus/);
  const missing = await deleteDownloadedFile(path.join(root, 'sudah-hilang.mp3'), { rootDir: root });
  assert.deepEqual({ removed: missing.removed, freedBytes: missing.freedBytes }, { removed: false, freedBytes: 0 });
  await fs.rm(outside, { force: true });
});

test('regresi TikTok 403: stderr mentah tidak ditampilkan, user dapat pesan impersonation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-403-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const raw = '[vm.tiktok] Extracting URL: https://vt.tiktok.com/YSJxSS8dD9/\n'
    + '[TikTok] 7710481866704309524: Downloading webpage with challenge cookie\n'
    + 'WARNING: [TikTok] The extractor is attempting impersonation, but no impersonate target is available. If you encounter errors, then see https://github.com/yt-dlp/yt-dlp#impersonation\n'
    + 'ERROR: [TikTok] 7710481866704309524: Unable to download webpage: HTTP Error 403: Forbidden (caused by <HTTPError 403: Forbidden>)';
  const execImpl = async () => { throw Object.assign(new Error('Command failed'), { stderr: raw }); };
  let sent = '';
  await assert.rejects(downloadLocalVideo('https://vt.tiktok.com/YSJxSS8dD9/', {
    execImpl, rootDir: root, env: { DOWNLOAD_ROOT: root },
  }), error => {
    sent = error.message;
    assert.match(error.message, /curl_cffi|menolak permintaan otomatis|HTTP 403/i, 'pesan harus menjelaskan sebab yang bisa ditindaklanjuti');
    assert.doesNotMatch(error.message, /ERROR:|WARNING:|Extracting URL|HTTPError|Downloading webpage/, 'stderr mentah tidak boleh nampang ke user');
    assert.doesNotMatch(error.message, /vt\.tiktok\.com\/YSJxSS8dD9/, 'tautan asal jangan diulang mentah');
    assert.doesNotMatch(error.message, /7710481866704309524/, 'id video mentah jangan dibuang ke chat');
    return true;
  });
  assert.ok(sent.length > 20);
  void execImpl;
});

test('klasifikasi kegagalan yt-dlp: 403/impersonation, rate limit, privat, DNS, tanpa kecocokan', () => {
  assert.equal(classifyDownloadFailure({ stderr: 'WARNING: [TikTok] The extractor is attempting impersonation, but no impersonate target is available.\nERROR: HTTP Error 403: Forbidden' }).kind, 'IMPERSONATION');
  assert.equal(classifyDownloadFailure({ stderr: 'ERROR: [TikTok] Unable to download webpage: HTTP Error 403: Forbidden' }).kind, 'BLOCKED_403', '403 tanpa kata impersonation -> tetap dijelaskan dengan saran curl_cffi');
  assert.match(classifyDownloadFailure({ stderr: 'ERROR: [TikTok] Unable to download webpage: HTTP Error 403: Forbidden' }).user, /curl_cffi/i);
  assert.equal(classifyDownloadFailure({ stderr: 'ERROR: Unable to download: HTTP Error 403: Forbidden' }).kind, 'BLOCKED_403');
  assert.equal(classifyDownloadFailure({ stderr: 'ERROR: [http] Got HTTP Error 429 Too Many Requests' }).kind, 'RATE_LIMIT');
  assert.equal(classifyDownloadFailure({ stderr: 'ERROR: [youtube] Video is unavailable. Sign in to confirm' }).kind, 'SOURCE_UNAVAILABLE');
  assert.equal(classifyDownloadFailure({ stderr: 'ERROR: unable to connect: Temporary failure in name resolution' }).kind, 'NETWORK');
  assert.equal(classifyDownloadFailure({ stderr: 'ERROR: [support] Unable to extract: no extractor found' }).kind, 'UNSUPPORTED');
  const unknown = classifyDownloadFailure({ stderr: 'ERROR: sesuatu yang aneh' });
  assert.equal(unknown.kind, 'UNKNOWN');
  assert.equal(unknown.user, null, 'belum dikenali = tidak ada pesan bawaan');
  assert.match(friendlyDownloadFailure(unknown), /Unduhan lokal gagal/i, 'fallback jujur, bukan traceback');
  assert.match(friendlyDownloadFailure({ stderr: 'no impersonate target is available' }), /curl_cffi/i);
  assert.doesNotMatch(friendlyDownloadFailure({ stderr: 'ERROR: x\nWARNING: y\nTraceback (most recent call last)' }), /Traceback/);
});

test('YT_DLP_IMPERSONATE ditambahkan ke argumen yt-dlp saat owner memasang curl_cffi', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-imp-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const execImpl = async (_bin, args) => {
    calls.push(args);
    const output = args[args.indexOf('-o') + 1].replace('%(id)s.%(ext)s', 'clip.mp4');
    await fs.writeFile(output, Buffer.from('sample-bytes'));
    return { stdout: `${output}\n` };
  };
  await downloadLocalVideo('https://vt.tiktok.com/YSJxSS8dD9/', { execImpl, rootDir: root, env: { YT_DLP_IMPERSONATE: 'chrome-131' } });
  assert.ok(calls.length >= 1);
  for (const args of calls) {
    const idx = args.indexOf('--impersonate');
    assert.notEqual(idx, -1, 'flag --impersonate harus ikut terkirim');
    assert.equal(args[idx + 1], 'chrome-131');
  }
  // nilai mati = jangan kirim flag (yt-dlp versi lama akan error)
  const calls2 = [];
  const exec2 = async (_bin, args) => {
    calls2.push(args);
    const output = args[args.indexOf('-o') + 1].replace('%(id)s.%(ext)s', 'clip.mp4');
    await fs.writeFile(output, Buffer.from('sample-bytes'));
    return { stdout: `${output}\n` };
  };
  await downloadLocalVideo('https://vt.tiktok.com/YSJxSS8dD9/', { execImpl: exec2, rootDir: root, env: { YT_DLP_IMPERSONATE: 'off' } });
  assert.ok(calls2.every(args => !args.includes('--impersonate')), 'nilai off/0/false tidak menambah flag');
});
