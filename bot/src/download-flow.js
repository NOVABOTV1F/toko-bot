import { getResourceLimits } from './resource-queue.js';

// Alur bersama downloader: MP4 dulu, lalu MP3, lalu lirik.
// Setiap langkah punya pesan kegagalan sendiri supaya user tidak mendapat klaim "berhasil" yang palsu.

const clean = value => String(value?.message || value || 'gagal')
  .replace(/^\s*(?:Error|TypeError|FetchError):\s*/i, '')
  .replace(/https?:\/\/\S+/gi, '[tautan disamarkan]')
  .replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]')
  .replace(/\b([A-Z0-9_]*(?:TOKEN|API[_-]?KEY|PASSWORD|SECRET)[A-Z0-9_]*)\s*[:=]\s*[^\s,;]+/gi, '$1=[disamarkan]')
  .replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);

const mb = bytes => (Number(bytes || 0) / 1024 / 1024).toFixed(1);

async function notify(fn, text) {
  if (!fn) return;
  try { await fn(text); } catch { /* notifikasi tidak boleh membatalkan unduhan */ }
}

/** Prioritas antrean: owner real-time, lalu ukuran hasil terkecil bila metadata tersedia. */
export function downloadQueueOptions({ label = 'download', owner = false, sizeBytes = null, notify: sendMessage } = {}) {
  return {
    label,
    owner: owner === true,
    sizeBytes: Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : null,
    onQueued: ({ position, reason, minFreeDiskBytes }) => notify(sendMessage,
      `Permintaan ${label} masuk antrean #${position}. Bot lanjut otomatis setelah job sebelumnya selesai${reason === 'disk' ? ` (menunggu ruang disk minimal ${Math.round((minFreeDiskBytes || 0) / 1024 / 1024)} MB)` : ''}.`),
  };
}

async function stepTry(primary, fallback) {
  // Layanan utama yang mengembalikan null/undefined (mis. API tidak punya hasil)
  // harus dianggap gagal supaya downloader lokal tetap dicoba, bukan "hasil kosong".
  const run = async task => {
    const file = await task();
    if (!file?.buffer?.length) throw new Error('hasil kosong');
    return file;
  };
  try { return { file: await run(primary), error: null }; }
  catch (error) {
    if (error?.code === 'MP3_DURATION_LIMIT') return { file: null, error };
    try { return { file: await fallback(), error: null }; }
    catch (fallbackError) {
      if (fallbackError?.code === 'MP3_DURATION_LIMIT') return { file: null, error: fallbackError };
      const combined = new Error(`${clean(error)} | lokal: ${clean(fallbackError)}`);
      combined.raw = { primaryError: error, fallbackError };
      return { file: null, error: combined };
    }
  }
}

/**
 * @param {object} options
 * @param {boolean} options.video  kirim MP4 lebih dulu
 * @param {boolean} options.audio  kirim MP3 setelahnya
 * @param {boolean} options.lyrics kirim lirik bila tersedia
 * @param {function} options.notifyOwner  pemberitahuan privat owner (batas durasi/ukuran)
 */
const flagOn = value => /^(1|true|yes|on)$/i.test(String(value ?? '').trim());

export async function runDownloadFlow(options) {
  const {
    source, video = false, audio = true, lyrics = false,
    services = {}, limits = getResourceLimits(), owner = false,
    sendVideo, sendAudio, sendLyrics, notify: sendMessage, notifyOwner,
    titleHint = '', probeImpl, logger = console,
    // Pesan "sedang diproses" hanya kalau diminta; kegagalan & ringkasan tetap selalu dikirim.
    progress = flagOn((options.env || process.env).DOWNLOAD_PROGRESS_MSG),
  } = options;
  const summary = { video: null, audio: null, lyrics: null, startedAt: Date.now() };

  if (!video && !audio && !lyrics) {
    await notify(sendMessage, 'Tidak ada file yang diminta. Gunakan .play (MP4+MP3+lirik), .mp3, atau .tt (video+audio).');
    return summary;
  }

  if (video) {
    if (progress) await notify(sendMessage, '🎬 Langkah 1/3 · MP4: sedang diunduh. File video dikirim dulu, lalu MP3, lalu lirik.');
    const attempt = await stepTry(async () => services.downloadNazeVideo ? services.downloadNazeVideo(source) : null, () => services.downloadLocalVideo(source, { env: process.env, probeImpl }));
    if (attempt.error) {
      summary.video = { ok: false, reason: clean(attempt.error), raw: attempt.error?.raw };
      await notify(sendMessage, `❌ MP4 GAGAL: ${summary.video.reason}\nMP3 tetap dicoba berikutnya.`);
    } else {
      const file = attempt.file;
      try {
        if (!file?.buffer?.length) throw new Error('hasil kosong');
        if ((file.sizeBytes ?? file.buffer.length) > limits.maxDownloadBytes) {
          const error = new Error(`Ukuran MP4 ${mb(file.sizeBytes ?? file.buffer.length)} MB melewati target ${limits.maxDownloadMb} MB; file dibersihkan.`);
          error.code = 'SIZE_LIMIT';
          throw error;
        }
        await sendVideo(file);
        const sizeBytes = file.sizeBytes ?? file.buffer.length;
        summary.video = { ok: true, sizeBytes };
        const overSendLimit = sizeBytes > limits.sendLimitMb * 1024 * 1024;
        const limitNote = overSendLimit ? `\n⚠️ ${file.sendLimitNotice || `Ukuran ${mb(sizeBytes)} MB melewati batas kirim ${limits.sendLimitMb} MB; sebagian platform menolak file sebesar ini.`}` : '';
        if (progress) await notify(sendMessage, `✅ MP4 terkirim (${mb(sizeBytes)} MB).${limitNote}\nLangkah 2/3 · MP3: sedang diunduh.`);
        else if (overSendLimit) await notify(sendMessage, `⚠️ MP4 terkirim ${mb(sizeBytes)} MB, melewati batas kirim ${limits.sendLimitMb} MB. ${file.sendLimitNotice || 'Kalau platform menolak, minta versi audio saja (.mp3).'}`);
      } catch (error) {
        summary.video = { ok: false, reason: `file siap tetapi gagal dikirim: ${clean(error)}` };
        await notify(sendMessage, `❌ MP4 sudah diunduh tetapi GAGAL dikirim: ${summary.video.reason}`);
        if (progress) await notify(sendMessage, 'Langkah 2/3 · MP3: sedang diunduh.');
      }
    }
  } else if (audio && progress) {
    await notify(sendMessage, '🎵 MP3: sedang diunduh (MP4 dilewati sesuai perintah).');
  }

  if (audio) {
    const attempt = await stepTry(async () => services.downloadNazeMp3 ? services.downloadNazeMp3(source) : null, () => services.downloadLocalMp3(source, { env: process.env, probeImpl, onDurationBlocked: info => notify(notifyOwner, `🔎 MP3 dibatalkan (batas ${info.limitMinutes} menit)\nSumber: [tautan]\nDurasi: ${Math.ceil((info.durationSeconds || 0) / 60)} menit\nFile sementara dibersihkan otomatis.`) }));
    const error = attempt.error;
    if (error?.code === 'MP3_DURATION_LIMIT') {
      summary.audio = { ok: false, reason: clean(error), blocked: 'duration' };
      await notify(sendMessage, `⛔ MP3 DIBATALKAN: ${clean(error)}\nOwner bisa menaikkan batas lewat MP3_MAX_DURATION_MIN di environment.`);
    } else if (error) {
      summary.audio = { ok: false, reason: clean(error), raw: error?.raw };
      await notify(sendMessage, `❌ MP3 GAGAL: ${summary.audio.reason}${video ? '' : '\n(Gagal total: tidak ada file yang terkirim.)'}`);
    } else {
      const file = attempt.file;
      try {
        if (!file?.buffer?.length) throw new Error('hasil kosong');
        if ((file.sizeBytes ?? file.buffer.length) > limits.maxDownloadBytes) {
          const sendError = new Error(`Ukuran MP3 ${mb(file.sizeBytes ?? file.buffer.length)} MB melewati target ${limits.maxDownloadMb} MB.`);
          sendError.code = 'SIZE_LIMIT';
          throw sendError;
        }
        await sendAudio(file);
        summary.audio = { ok: true, sizeBytes: file.sizeBytes ?? file.buffer.length, durationSeconds: file.durationSeconds ?? null };
        if (progress) await notify(sendMessage, `✅ MP3 terkirim (${mb(file.sizeBytes ?? file.buffer.length)} MB${file.durationSeconds ? `, ${Math.round(file.durationSeconds / 60)} menit` : ''}).`);
      } catch (sendError) {
        summary.audio = { ok: false, reason: `file siap tetapi gagal dikirim: ${clean(sendError)}` };
        await notify(sendMessage, `❌ MP3 sudah diunduh tetapi GAGAL dikirim: ${summary.audio.reason}`);
      }
    }
  }

  if (lyrics) {
    if (progress) await notify(sendMessage, '📝 Langkah 3/3 · mencari lirik bertimestamp.');
    try {
      if (!services.getTimedLyrics) throw new Error('modul lirik tidak tersedia');
      const timed = await services.getTimedLyrics(source, { fetchImpl: services.fetchImpl });
      if (timed?.lrc) {
        await sendLyrics(timed);
        summary.lyrics = { ok: true, bytes: Buffer.byteLength(timed.lrc, 'utf8') };
        if (progress) await notify(sendMessage, `✅ Lirik terkirim (.lrc)${timed.artist ? ` · ${String(timed.artist).slice(0, 80)}` : ''}.`);
      } else {
        summary.lyrics = { ok: false, reason: timed?.reason ? clean(timed.reason) : 'lirik tidak ditemukan untuk sumber ini' };
        await notify(sendMessage, `ℹ️ Lirik tidak tersedia: ${summary.lyrics.reason}. MP4/MP3 yang sudah terkirim tetap valid.`);
      }
    } catch (error) {
      summary.lyrics = { ok: false, reason: clean(error) };
      await notify(sendMessage, `❌ Pencarian lirik GAGAL: ${summary.lyrics.reason}. MP4/MP3 yang sudah terkirim tetap valid.`);
    }
  }

  summary.elapsedMs = Date.now() - summary.startedAt;
  const sent = [], failed = [];
  if (video) { summary.video?.ok ? sent.push('MP4') : failed.push('MP4'); }
  if (audio) { summary.audio?.ok ? sent.push('MP3') : failed.push('MP3'); }
  if (lyrics) { summary.lyrics?.ok ? sent.push('lirik') : failed.push('lirik'); }
  const summaryLine = `RINGKASAN ${sent.length ? `terkirim: ${sent.join(', ')}` : 'tidak ada file terkirim'}${failed.length ? ` · gagal: ${failed.join(', ')}` : ''} · ${mb((summary.video?.sizeBytes || 0) + (summary.audio?.sizeBytes || 0))} MB total.`;
  if (failed.length || progress) await notify(sendMessage, summaryLine);
  return { ...summary, titleHint, source, cleanSource: clean(source) };
}
