import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadQueueOptions, runDownloadFlow } from './download-flow.js';

function harness({ video = () => ({ buffer: Buffer.alloc(2 * 1024 * 1024), sizeBytes: 2 * 1024 * 1024, mime: 'video/mp4' }), audio = () => ({ buffer: Buffer.alloc(1024), sizeBytes: 1024, mime: 'audio/mpeg' }), lyrics = () => ({ lrc: '[00:01.00] halo', title: 'Judul' }) } = {}) {
  const messages = [], sent = [], ownerMessages = [];
  const services = {
    downloadNazeVideo: async () => { throw new Error('layanan online tidak tersedia'); },
    downloadLocalVideo: async () => video(),
    downloadNazeMp3: async () => { throw new Error('layanan online tidak tersedia'); },
    downloadLocalMp3: async () => audio(),
    getTimedLyrics: async () => lyrics(),
  };
  const options = {
    source: 'https://youtu.be/sample', services, owner: false,
    notify: text => { messages.push(text); return Promise.resolve(); },
    notifyOwner: text => { ownerMessages.push(text); return Promise.resolve(); },
    sendVideo: file => { sent.push(['mp4', file]); return Promise.resolve(); },
    sendAudio: file => { sent.push(['mp3', file]); return Promise.resolve(); },
    sendLyrics: timed => { sent.push(['lrc', timed]); return Promise.resolve(); },
  };
  return { messages, sent, ownerMessages, options, services };
}

test('MP4 dikirim lebih dulu, lalu MP3, lalu lirik, berurutan', async () => {
  const h = harness();
  const summary = await runDownloadFlow({ ...h.options, video: true, audio: true, lyrics: true, progress: true });
  assert.deepEqual(h.sent.map(x => x[0]), ['mp4', 'mp3', 'lrc']);
  assert.equal(summary.video.ok, true);
  assert.equal(summary.audio.ok, true);
  assert.equal(summary.lyrics.ok, true);
  assert.match(h.messages[0], /Langkah 1\/3 · MP4/);
  assert.match(h.messages.join('\n'), /✅ MP4 terkirim/);
  assert.match(h.messages.join('\n'), /Langkah 2\/3 · MP3/);
  assert.match(h.messages.join('\n'), /✅ MP3 terkirim/);
  assert.match(h.messages.join('\n'), /Langkah 3\/3/);
  assert.match(h.messages.at(-1), /RINGKASAN terkirim: MP4, MP3, lirik/);
});

test('kegagalan MP4, MP3, dan lirik punya pesan berbeda dan tidak mengklaim berhasil', async () => {
  const h = harness({
    video: () => { throw new Error('Requested format is not available'); },
    audio: () => { throw new Error('ffmpeg hilang'); },
    lyrics: () => ({ lrc: '', reason: 'lirik tidak ditemukan' }),
  });
  const summary = await runDownloadFlow({ ...h.options, video: true, audio: true, lyrics: true });
  const text = h.messages.join('\n');
  assert.match(text, /❌ MP4 GAGAL: .*Requested format is not available/);
  assert.match(text, /❌ MP3 GAGAL: .*ffmpeg hilang/);
  assert.match(text, /ℹ️ Lirik tidak tersedia: lirik tidak ditemukan/);
  assert.match(text, /RINGKASAN tidak ada file terkirim · gagal: MP4, MP3, lirik/);
  assert.equal(h.sent.length, 0);
  assert.equal(summary.video.ok, false);
  assert.equal(summary.audio.ok, false);
  assert.equal(summary.lyrics.ok, false);
});

test('MP3 yang melewati batas durasi dibatalkan dan owner dapat notifikasi privat', async () => {
  const h = harness({
    audio: () => { const e = new Error('Durasi sumber 90 menit melewati batas MP3 70 menit. Unduhan dibatalkan dan file sementara dibersihkan.'); e.code = 'MP3_DURATION_LIMIT'; throw e; },
  });
  h.services.downloadLocalMp3 = async (url, options) => {
    await options.onDurationBlocked({ source: url, durationSeconds: 90 * 60, limitMinutes: 70 });
    const e = new Error('Durasi sumber 90 menit melewati batas MP3 70 menit. Unduhan dibatalkan dan file sementara dibersihkan.');
    e.code = 'MP3_DURATION_LIMIT';
    throw e;
  };
  const summary = await runDownloadFlow({ ...h.options, video: false, audio: true, lyrics: false });
  assert.match(h.messages.join('\n'), /⛔ MP3 DIBATALKAN: Durasi sumber 90 menit melewati batas MP3 70 menit/);
  assert.match(h.messages.join('\n'), /MP3_MAX_DURATION_MIN/);
  assert.equal(h.ownerMessages.length, 1);
  assert.match(h.ownerMessages[0], /MP3 dibatalkan \(batas 70 menit\)/);
  assert.equal(summary.audio.blocked, 'duration');
});

test('lirik dianggap langkah opsional: tanpa lirik tidak disebut gagal total', async () => {
  const h = harness({ lyrics: () => ({ lrc: '' }) });
  const summary = await runDownloadFlow({ ...h.options, video: true, audio: true, lyrics: true });
  assert.deepEqual(h.sent.map(x => x[0]), ['mp4', 'mp3']);
  assert.equal(summary.lyrics.ok, false);
  assert.match(h.messages.at(-1), /gagal: lirik/);
  assert.match(h.messages.at(-1), /terkirim: MP4, MP3/);
});

test('file MP4 yang melewati target 200 MB dilaporkan sebagai kegagalan, bukan keberhasilan', async () => {
  const h = harness({ video: () => ({ buffer: Buffer.alloc(1024), sizeBytes: 260 * 1024 * 1024 }) });
  const summary = await runDownloadFlow({ ...h.options, video: true, audio: false, lyrics: false, limits: { maxDownloadBytes: 200 * 1024 * 1024, maxDownloadMb: 200, sendLimitMb: 50 } });
  assert.equal(summary.video.ok, false);
  assert.match(summary.video.reason, /melewati target 200 MB/);
  assert.equal(h.sent.length, 0);
});

test('Telegram: MP4 60 MB yang lolos unduh dilaporkan gagal (target standar 50 MB), tidak ada link mentah', async () => {
  const MB = 1024 * 1024;
  const h = harness({ video: () => ({ buffer: Buffer.alloc(1024), sizeBytes: 60 * MB }) });
  const summary = await runDownloadFlow({ ...h.options, channel: 'telegram', video: true, audio: false, lyrics: false });
  assert.equal(summary.video.ok, false);
  assert.match(summary.video.reason, /melewati target 50 MB/);
  assert.equal(h.sent.length, 0, 'file di atas batas 50 MB tidak pernah dikirim');
  const text = h.messages.join('\n');
  assert.match(text, /MP4 sudah diunduh tetapi GAGAL dikirim/);
  assert.doesNotMatch(text, /https?:\/\//, 'pesan tidak membocorkan URL/tautan mentah');
  assert.equal(summary.channel, 'telegram');
});

test('Telegram: MP3 60 MB ditahan dari kirim, user dapat pesan jujur + nama file di server', async () => {
  const MB = 1024 * 1024;
  const h = harness({ audio: () => ({ buffer: null, outboxPath: 'data/downloads/outbox/arsip.mp3', sizeBytes: 60 * MB }) });
  const summary = await runDownloadFlow({ ...h.options, channel: 'telegram', video: false, audio: true, lyrics: false });
  assert.equal(summary.audio.ok, false);
  assert.equal(summary.audio.blocked, 'send_limit');
  assert.equal(h.sent.length, 0, 'arsip tidak dikirim mentah sebagai link');
  const text = h.messages.join('\n');
  assert.match(text, /TIDAK BISA dikirim \(bot Telegram 50 MB\)/);
  assert.match(text, /tersimpan di server: arsip\.mp3/);
  assert.doesNotMatch(text, /https?:\/\//);
  assert.match(h.ownerMessages.join('\n'), /MP3 60\.0 MB tidak bisa dikirim \(bot Telegram 50 MB\)/);
});

test('WhatsApp: file tanpa buffer ditahan dengan label batas WhatsApp, bukan Telegram', async () => {
  const MB = 1024 * 1024;
  const h = harness({ audio: () => ({ buffer: null, outboxPath: 'data/downloads/outbox/besar.mp3', sizeBytes: 70 * MB }) });
  const summary = await runDownloadFlow({ ...h.options, channel: 'whatsapp', video: false, audio: true, lyrics: false });
  assert.equal(summary.audio.blocked, 'send_limit');
  const text = h.messages.join('\n');
  assert.match(text, /TIDAK BISA dikirim \(WhatsApp 180 MB\)/);
  assert.doesNotMatch(text, /Telegram/);
});

test('WhatsApp: MP4 60 MB tetap dikirim dan tidak disebut tidak bisa terkirim', async () => {
  const MB = 1024 * 1024;
  const h = harness({ video: () => ({ buffer: Buffer.alloc(1024), sizeBytes: 60 * MB, mime: 'video/mp4' }) });
  const summary = await runDownloadFlow({ ...h.options, channel: 'whatsapp', video: true, audio: false, lyrics: false, progress: true });
  assert.equal(summary.video.ok, true);
  assert.equal(summary.channel, 'whatsapp');
  assert.deepEqual(h.sent.map(x => x[0]), ['mp4']);
  const text = h.messages.join('\n');
  assert.doesNotMatch(text, /TIDAK BISA dikirim/);
  assert.match(text, /✅ MP4 terkirim \(60\.0 MB\)/);
});

test('channel diteruskan ke downloader lokal supaya batas ukuran ikut per-channel', async () => {
  const seen = [];
  const h = harness();
  h.services.downloadLocalVideo = async (_url, opts) => { seen.push(['video', opts.channel]); return { buffer: Buffer.alloc(1024), sizeBytes: 1024 }; };
  h.services.downloadLocalMp3 = async (_url, opts) => { seen.push(['mp3', opts.channel]); return { buffer: Buffer.alloc(1024), sizeBytes: 1024 }; };
  await runDownloadFlow({ ...h.options, channel: 'whatsapp', video: true, audio: true, lyrics: false });
  assert.deepEqual(seen, [['video', 'whatsapp'], ['mp3', 'whatsapp']]);
});

test('token dan URL disanitasi dari pesan kegagalan', async () => {
  const h = harness({ audio: () => { throw new Error('gagal 123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxx di https://api.telegram.org/botxyz/download'); } });
  await runDownloadFlow({ ...h.options, video: false, audio: true, lyrics: false });
  const text = h.messages.join('\n');
  assert.doesNotMatch(text, /AAHxxxx/);
  assert.doesNotMatch(text, /api\.telegram\.org\/botxyz/);
});

test('opsi antrean menandai owner dan ukuran perkiraan untuk penjadwal', () => {
  const opts = downloadQueueOptions({ label: 'unduh-mp4', owner: true, sizeBytes: 12 * 1024 * 1024 });
  assert.equal(opts.owner, true);
  assert.equal(opts.sizeBytes, 12 * 1024 * 1024);
  assert.equal(downloadQueueOptions({ sizeBytes: Number.NaN }).sizeBytes, null);
  const notes = [];
  downloadQueueOptions({ sizeBytes: 1, notify: undefined }).onQueued?.({ position: 2, reason: 'disk', minFreeDiskBytes: 180 * 1024 * 1024 });
  const withNotify = downloadQueueOptions({ label: 'mp3', notify: t => notes.push(t) });
  withNotify.onQueued({ position: 3, reason: 'disk', minFreeDiskBytes: 180 * 1024 * 1024 });
  assert.match(notes[0], /antrean #3/);
  assert.match(notes[0], /ruang disk minimal 180 MB/);
});

test('mode senyap: tanpa pesan progres, tapi kegagalan tetap dilaporkan', async () => {
  const h = harness();
  await runDownloadFlow({ ...h.options, video: true, audio: true, lyrics: true, progress: false });
  assert.deepEqual(h.messages, [], `sukses penuh tidak boleh kirim teks tambahan: ${JSON.stringify(h.messages)}`);
  assert.deepEqual(h.sent.map(x => x[0]), ['mp4', 'mp3', 'lrc'], 'media tetap dikirim berurutan');

  const h2 = harness({ audio: () => { throw new Error('ffmpeg hilang'); } });
  await runDownloadFlow({ ...h2.options, video: true, audio: true, lyrics: false, progress: false });
  const text = h2.messages.join('\n');
  assert.match(text, /❌ MP3 GAGAL: .*ffmpeg hilang/);
  assert.match(text, /RINGKASAN terkirim: MP4 · gagal: MP3/);
  assert.deepEqual(h2.sent.map(x => x[0]), ['mp4']);
});

test('batas kirim platform tetap diberitahu walau mode senyap', async () => {
  const h = harness({ video: () => ({ buffer: Buffer.alloc(1024), sizeBytes: 80 * 1024 * 1024 }) });
  await runDownloadFlow({ ...h.options, video: true, audio: false, lyrics: false, progress: false, limits: { maxDownloadBytes: 200 * 1024 * 1024, maxDownloadMb: 200, sendLimitMb: 50 } });
  const text = h.messages.join('\n');
  assert.match(text, /melewati batas kirim 50 MB/);
  assert.match(text, /\.mp3/);
});

test('setelah terkirim: salinan server dihapus + ruang dilaporkan (hemat disk)', async () => {
  const MB = 1024 * 1024;
  const h = harness({
    video: () => ({ buffer: Buffer.alloc(1024), sizeBytes: 3 * MB, mime: 'video/mp4', archivedPath: 'data/downloads/outbox/v.mp4', archivedSizeBytes: 9 * MB }),
    audio: () => ({ buffer: Buffer.alloc(1024), sizeBytes: 1 * MB, archivedPath: 'data/downloads/outbox/a.mp3', archivedSizeBytes: 5 * MB }),
  });
  const wiped = [];
  h.options.services.afterSendCleanup = file => { wiped.push(file.archivedPath); return Promise.resolve({ removed: true, freedBytes: 4 * MB }); };
  const summary = await runDownloadFlow({ ...h.options, video: true, audio: true, lyrics: false, progress: true });
  assert.deepEqual(wiped, ['data/downloads/outbox/v.mp4', 'data/downloads/outbox/a.mp3']);
  assert.equal(summary.freedBytes, 8 * MB);
  const text = h.messages.join('\n');
  assert.match(text, /dihapus otomatis \(hemat 4\.0 MB\)/);
  assert.match(text, /🧹 8\.0 MB dibersihkan dari server/);
});

test('arsip tidak dihapus kalau pengiriman gagal (barang belum sampai ke user)', async () => {
  const MB = 1024 * 1024;
  const h = harness({ audio: () => ({ buffer: null, outboxPath: 'data/downloads/outbox/arsip.mp3', archivedPath: 'data/downloads/outbox/arsip.mp3', sizeBytes: 60 * MB }) });
  let called = 0;
  h.options.services.afterSendCleanup = () => { called += 1; return Promise.resolve({ removed: true, freedBytes: MB }); };
  const summary = await runDownloadFlow({ ...h.options, channel: 'telegram', video: false, audio: true, lyrics: false });
  assert.equal(summary.audio.blocked, 'send_limit');
  assert.equal(called, 0, 'file yang tidak terkirim harus tetap ada untuk /bersihin');
  assert.match(h.messages.join('\n'), /\/bersihin/);
});

test('sapuan otomatis dipanggil setelah job selesai (dan tidak bikin unduhan gagal)', async () => {
  const h = harness();
  let sweeps = 0;
  h.options.services.sweepAfterJob = () => { sweeps += 1; return Promise.resolve({ deleted: 2 }); };
  await runDownloadFlow({ ...h.options, video: true, audio: true, lyrics: false, progress: true });
  assert.equal(sweeps, 1);
  const h2 = harness();
  h2.options.services.sweepAfterJob = () => { throw new Error('disk sibuk'); };
  const summary = await runDownloadFlow({ ...h2.options, video: true, audio: false, lyrics: false });
  assert.equal(summary.video.ok, true, 'gagal sapuan tidak boleh menggagalkan unduhan');
});
