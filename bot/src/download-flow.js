import { channelLimits } from './resource-queue.js';
import { mediaInfoLine, formatDuration, parseQualityHint } from './download-quality.js';
import { hostThrottle, retryPolicy, backoffDelayMs, formatWait, hostOf } from './download-throttle.js';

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

async function stepTry(primary, fallback, { onlineOff = false } = {}) {
  // Layanan utama yang mengembalikan null/undefined (mis. API tidak punya hasil)
  // harus dianggap gagal supaya downloader lokal tetap dicoba, bukan "hasil kosong".
  const run = async task => {
    const file = await task();
    if (!file?.buffer?.length && !file?.outboxPath) throw new Error('hasil kosong');
    return file;
  };
  if (onlineOff) {
    // Owner tidak memakai layanan online ( DOWNLOAD_ONLINE=off ): langsung yt-dlp lokal,
    // dengan alasan yang jujur di laporan, bukan "online gagal" yang menyesatkan.
    const skipped = Object.assign(new Error('jalur online tidak dipakai (DOWNLOAD_ONLINE=off), hanya yt-dlp lokal)'), { code: 'ONLINE_OFF' });
    try { return { file: await fallback(), error: null }; }
    catch (fallbackError) {
      if (fallbackError?.code === 'MP3_DURATION_LIMIT') return { file: null, error: fallbackError };
      const combined = new Error(`${clean(skipped)} | lokal: ${clean(fallbackError)}`);
      combined.raw = { primaryError: skipped, fallbackError };
      return { file: null, error: combined };
    }
  }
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
    source, video = false, audio = true, lyrics = false, channel = 'telegram',
    services = {}, env = process.env, limits = channelLimits(channel, env || process.env), owner = false,
    sendVideo, sendAudio, sendLyrics, notify: sendMessage, notifyOwner,
    // Lirik yang ditempel user (untuk dibuatkan timestamp estimasi) — opsional.
    lyricsText = '',
    titleHint = '', probeImpl, logger = console, throttle = hostThrottle({ env: env || process.env, logger }),
    sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)), requestedHeight = null,
    // Pesan "sedang diproses" hanya kalau diminta; kegagalan & ringkasan tetap selalu dikirim.
    progress = flagOn((options.env || process.env).DOWNLOAD_PROGRESS_MSG),
  } = options;
  const summary = { video: null, audio: null, lyrics: null, channel: limits.channel || channel, startedAt: Date.now() };
  const via = limits.channel === 'whatsapp' ? 'WhatsApp' : 'bot Telegram';
  const hint = requestedHeight ? { source: '', requestedHeight: Number(requestedHeight), hint: 'arg' } : parseQualityHint('');
  const wantedHeight = Number.isFinite(hint.requestedHeight) && hint.requestedHeight > 0 ? hint.requestedHeight : null;
  const maxDirectWait = Math.min(120_000, Math.max(0, Number((env || process.env).DOWNLOAD_COOLDOWN_WAIT_MS ?? 20_000) || 0));
  // Owner boleh mematikan jalur online sepenuhnya (tidak pakai NaZe): semua lewat yt-dlp lokal.
  const onlineOff = /^(0|false|off|none|no)$/i.test(String((env || process.env).DOWNLOAD_ONLINE || '').trim());

  /**
   * Jalur lokal dengan penjaga anti-gempur: kalau host masih dalam masa jeda (habis 403/429),
   * tunggu sebentar atau berhenti dengan ETA yang jujur, lalu retry hanya untuk sebab jaringan.
   */
  const localTask = async (kind, task) => {
    const policy = retryPolicy(env || process.env);
    let attempt = 0;
    for (;;) {
      attempt += 1;
      const left = throttle?.remainingMs?.(source) || 0;
      if (left > maxDirectWait) {
        throw Object.assign(new Error(`Masih jeda ${formatWait(left)} untuk ${hostOf(source) || 'sumber ini'} karena permintaan sebelumnya ditolak; coba lagi setelah itu (menembak ulang sekarang malah memperpanjang blokir).`), { code: 'COOLDOWN', failureKind: 'COOLDOWN' });
      }
      if (left > 0) {
        await notify(sendMessage, `⏳ Menunggu ${formatWait(left)} dulu (${hostOf(source)}) supaya tidak makin dibatasi, lanjut ${kind}.`);
        await sleepImpl(left);
      }
      try {
        const file = await task({ onStage: stage => { summary.stages = [...(summary.stages || []), stage]; } });
        throttle?.recordSuccess?.(source);
        return file;
      } catch (error) {
        const failureKind = error?.failureKind || (error?.code === 'VIDEO_SIZE_IMPOSSIBLE' ? 'SIZE_LIMIT' : null);
        if (failureKind && failureKind !== 'COOLDOWN') throttle?.recordFailure?.(source, failureKind);
        const retryable = failureKind && policy.kinds.includes(failureKind) && attempt <= policy.attempts;
        if (!retryable) throw error;
        const delay = backoffDelayMs(attempt, policy.delayMs);
        await notify(sendMessage, `🔁 ${kind}: ${clean(error)} — dicoba lagi (${attempt + 1}/${policy.attempts + 1}) setelah ${formatWait(delay)}.`);
        await sleepImpl(delay);
      }
    }
  };
  /**
   * Setelah file terkirim, salinan server-nya dihapus supaya disk kecil tidak penuh
   * (MEDIA_DELETE_AFTER_SEND default on). Yang tidak tembus batas kirim TETAP disimpan
   * agar masih bisa diambil manual, lalu disapu /bersihin setelah masa simpan habis.
   */
  const freedPaths = new Set();
  const releaseServerCopy = async (file) => {
    const target = file?.archivedPath || file?.outboxPath;
    if (!target || !services.afterSendCleanup) return null;
    try {
      const gone = await services.afterSendCleanup({ archivedPath: target });
      if (gone?.removed) {
        summary.freedBytes = (summary.freedBytes || 0) + (gone.freedBytes || 0);
        freedPaths.add(target);
        return gone;
      }
      return null;
    } catch { return null; }
  };
  /** Baris metadata (judul · durasi · kualitas · ukuran) yang ikut dikirim ke caption & laporan. */
  const metaFor = (kind, file) => mediaInfoLine({
    title: file?.title || titleHint, durationSeconds: file?.durationSeconds ?? null,
    resolution: file?.resolution ?? null, height: file?.height ?? null,
    sizeBytes: file?.sizeBytes ?? file?.buffer?.length ?? 0, kind,
  });

  if (!video && !audio && !lyrics) {
    await notify(sendMessage, 'Tidak ada file yang diminta. Gunakan .play (MP4+MP3+lirik), .mp3, atau .tt (video+audio).');
    return summary;
  }

  if (video) {
    if (progress) await notify(sendMessage, `🎬 Langkah 1/3 · MP4: sedang diunduh${wantedHeight ? ` (kualitas diminta ${wantedHeight}p)` : ''}. File video dikirim dulu, lalu MP3, lalu lirik.`);
    const attempt = await stepTry(async () => services.downloadNazeVideo ? services.downloadNazeVideo(source) : null, () => localTask('MP4', localOptions => services.downloadLocalVideo(source, { env, probeImpl, channel, requestedHeight: wantedHeight, logger, ...localOptions })), { onlineOff });
    if (attempt.error) {
      summary.video = { ok: false, reason: clean(attempt.error), raw: attempt.error?.raw, failureKind: attempt.error?.failureKind || null };
      await notify(sendMessage, `❌ MP4 GAGAL: ${summary.video.reason}\nMP3 tetap dicoba berikutnya.`);
    } else {
      const file = attempt.file;
      file.infoLine = metaFor('MP4', file);
      try {
        const sizeBytes = file.sizeBytes ?? file.buffer?.length ?? 0;
        if (!file?.buffer?.length && !file?.outboxPath) throw new Error('hasil kosong');
        if (sizeBytes > (limits.maxVideoBytes || limits.maxDownloadBytes)) {
          const error = new Error(`Ukuran MP4 ${mb(sizeBytes)} MB melewati target ${limits.maxVideoMb || limits.maxDownloadMb} MB; file dibersihkan.`);
          error.code = 'SIZE_LIMIT';
          throw error;
        }
        if (!file.buffer?.length) {
          // Jujur: file di atas batas kirim channel memang tidak bisa dikirim.
          summary.video = { ok: false, blocked: 'send_limit', sizeBytes, outboxPath: file.outboxPath };
          await notify(notifyOwner, `🔎 MP4 ${mb(sizeBytes)} MB tidak bisa dikirim (${via} ${limits.sendLimitMb} MB).\nFile di server: ${String(file.outboxPath || '').split('/').pop()} · hapus lewat .riwayat / .hapus.`);
          await notify(sendMessage, `📦 MP4 ${mb(sizeBytes)} MB selesai diunduh tetapi TIDAK BISA dikirim (${via} ${limits.sendLimitMb} MB).\nFile tersimpan di server: ${String(file.outboxPath || '').split('/').pop()}\nAmbil manual dari server atau hapus lewat /bersihin (file yatim disapu otomatis setelah batas simpan).\nLangkah 2/3 · MP3: sedang diunduh.`);
        } else {
          await sendVideo(file);
          summary.video = { ok: true, sizeBytes, title: file.title || null, durationSeconds: file.durationSeconds ?? null, durationLabel: file.durationLabel || formatDuration(file.durationSeconds), resolution: file.resolution || null, meta: file.infoLine || null, outboxPath: file.archivedPath || null, archivedSizeBytes: file.archivedSizeBytes || null, qualityNote: file.qualityNote || null };
          const overSend = sizeBytes > limits.sendLimitMb * 1024 * 1024;
          const infoNote = file.infoLine ? `\n${file.infoLine}` : '';
          const limitNote = overSend ? `\n⚠️ ${file.sendLimitNotice || `Ukuran ${mb(sizeBytes)} MB melewati batas kirim ${limits.sendLimitMb} MB; sebagian platform menolak file sebesar ini. Kalau gagal, minta versi audio saja (.mp3).`}` : '';
          const freedVideo = await releaseServerCopy(file);
          const archiveNote = freedVideo
            ? `\nℹ️ Versi besar (${mb(file.archivedSizeBytes || freedVideo.freedBytes)} MB) tadi tersimpan di server, sekarang dihapus otomatis (hemat ${mb(freedVideo.freedBytes)} MB) — set MEDIA_DELETE_AFTER_SEND=off kalau mau diarsip.`
            : (file.archivedPath ? `\nℹ️ Versi besar (${mb(file.archivedSizeBytes)} MB) juga tersimpan di server: ${String(file.archivedPath).split('/').pop()}` : '');
          if (progress) await notify(sendMessage, `✅ MP4 terkirim (${mb(sizeBytes)} MB).${infoNote}${file.qualityNote ? `\n🔧 ${file.qualityNote}` : ''}${limitNote}${archiveNote}\nLangkah 2/3 · MP3: sedang diunduh.`);
          else if (overSend || file.qualityNote || file.archivedPath) await notify(sendMessage, `✅ MP4 terkirim (${mb(sizeBytes)} MB).${file.qualityNote ? `\n🔧 ${file.qualityNote}` : ''}${limitNote || `Ukuran ${mb(sizeBytes)} MB melewati batas kirim ${limits.sendLimitMb} MB. Kalau platform menolak, minta versi audio saja (.mp3).`}${archiveNote}`);
        }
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
    const attempt = await stepTry(async () => services.downloadNazeMp3 ? services.downloadNazeMp3(source) : null, () => localTask('MP3', localOptions => services.downloadLocalMp3(source, { env, probeImpl, channel, logger, onDurationBlocked: info => notify(notifyOwner, `🔎 MP3 dibatalkan (batas ${info.limitMinutes} menit)\nSumber: [tautan]\nDurasi: ${Math.ceil((info.durationSeconds || 0) / 60)} menit\nFile sementara dibersihkan otomatis.`), ...localOptions })), { onlineOff });
    const error = attempt.error;
    if (error?.code === 'MP3_DURATION_LIMIT') {
      summary.audio = { ok: false, reason: clean(error), blocked: 'duration' };
      await notify(sendMessage, `⛔ MP3 DIBATALKAN: ${clean(error)}\nOwner bisa menaikkan batas lewat MP3_MAX_DURATION_MIN (default sekarang ${limits.maxAudioMinutes || 1440} menit; batas ukuran tetap ${limits.maxAudioMb || 80} MB).`);
    } else if (error) {
      summary.audio = { ok: false, reason: clean(error), raw: error?.raw, failureKind: error?.failureKind || null };
      await notify(sendMessage, `❌ MP3 GAGAL: ${summary.audio.reason}${video ? '' : '\n(Gagal total: tidak ada file yang terkirim.)'}`);
    } else {
      const file = attempt.file;
      file.infoLine = metaFor('MP3', file);
      try {
        const sizeBytes = file.sizeBytes ?? file.buffer?.length ?? 0;
        if (!file?.buffer?.length && !file?.outboxPath) throw new Error('hasil kosong');
        if (sizeBytes > (limits.maxAudioBytes || limits.maxDownloadBytes)) {
          const sendError = new Error(`Ukuran MP3 ${mb(sizeBytes)} MB melewati target ${limits.maxAudioMb || limits.maxDownloadMb} MB.`);
          sendError.code = 'SIZE_LIMIT';
          throw sendError;
        }
        if (!file.buffer?.length) {
          summary.audio = { ok: false, blocked: 'send_limit', sizeBytes, outboxPath: file.outboxPath, durationSeconds: file.durationSeconds ?? null };
          await notify(notifyOwner, `🔎 MP3 ${mb(sizeBytes)} MB tidak bisa dikirim (${via} ${limits.sendLimitMb} MB).\nFile di server: ${String(file.outboxPath || '').split('/').pop()} · hapus lewat .riwayat / .hapus.`);
          await notify(sendMessage, `📦 MP3 ${mb(sizeBytes)} MB selesai diunduh tetapi TIDAK BISA dikirim (${via} ${limits.sendLimitMb} MB).\nFile tersimpan di server: ${String(file.outboxPath || '').split('/').pop()}\nHapus lewat /bersihin atau .riwayat kalau tidak dibutuhkan.`);
        } else {
          await sendAudio(file);
          summary.audio = { ok: true, sizeBytes, title: file.title || null, durationSeconds: file.durationSeconds ?? null, durationLabel: file.durationLabel || formatDuration(file.durationSeconds), resolution: file.resolution || null, meta: file.infoLine || null, outboxPath: file.archivedPath || null, archivedSizeBytes: file.archivedSizeBytes || null, qualityNote: file.qualityNote || null };
          const overAudio = sizeBytes > limits.sendLimitMb * 1024 * 1024;
          const freedAudio = await releaseServerCopy(file);
          const archiveNote = freedAudio
            ? `\nℹ️ Versi besar (${mb(file.archivedSizeBytes || freedAudio.freedBytes)} MB) tadi tersimpan di server, sekarang dihapus otomatis (hemat ${mb(freedAudio.freedBytes)} MB) — set MEDIA_DELETE_AFTER_SEND=off kalau mau diarsip.`
            : (file.archivedPath ? `\nℹ️ Versi besar (${mb(file.archivedSizeBytes)} MB) tersimpan di server: ${String(file.archivedPath).split('/').pop()}` : '');
          const limitNote = overAudio ? `\n⚠️ ${file.sendLimitNotice || `Ukuran ${mb(sizeBytes)} MB melewati batas kirim ${limits.sendLimitMb} MB.`}` : '';
          const infoNote = file.infoLine ? `\n${file.infoLine}` : '';
          if (progress || file.qualityNote || file.archivedPath || overAudio) await notify(sendMessage, `✅ MP3 terkirim (${mb(sizeBytes)} MB${file.durationSeconds ? `, ${Math.round(file.durationSeconds / 60)} menit` : ''}).${infoNote}${file.qualityNote ? `\n🔧 ${file.qualityNote}` : ''}${limitNote}${archiveNote}`);
        }
      } catch (sendError) {
        summary.audio = { ok: false, reason: `file siap tetapi gagal dikirim: ${clean(sendError)}` };
        await notify(sendMessage, `❌ MP3 sudah diunduh tetapi GAGAL dikirim: ${summary.audio.reason}`);
      }
    }
  }

  let lyricsResult = null;
  if (lyrics) {
    if (progress) await notify(sendMessage, `📝 Langkah ${video || audio ? 3 : 1}/3 · mencari lirik bertimestamp.`);
    // Judul/artis/durasi diambil dari hasil unduhan yang sudah ada (bukan tebakan), biar pencarian lirik pas.
    const seed = [summary.video, summary.audio].find(row => row?.ok) || {};
    try {
      if (!services.getTimedLyrics) throw new Error('modul lirik tidak tersedia');
      const timed = await services.getTimedLyrics(source, {
        fetchImpl: services.fetchImpl,
        env,
        title: seed.title || titleHint || '',
        artist: seed.artist || '',
        durationSeconds: seed.durationSeconds || null,
        plainText: lyricsText || '',
      });
      lyricsResult = timed || null;
      if (timed?.lrc) {
        await sendLyrics(timed);
        summary.lyrics = { ok: true, bytes: Buffer.byteLength(timed.lrc, 'utf8'), kind: timed.kind || 'synced', estimated: timed.estimated === true, title: timed.title || seed.title || null, artist: timed.artist || seed.artist || null };
        if (progress) await notify(sendMessage, `✅ Lirik terkirim (.lrc · ${summary.lyrics.estimated ? 'sinkronisasi ESTIMASI' : 'sinkron resmi'})${timed.artist ? ` · ${String(timed.artist).slice(0, 80)}` : ''}.${timed.note ? `\nℹ️ ${timed.note}` : ''}`);
      } else {
        summary.lyrics = { ok: false, reason: timed?.reason ? clean(timed.reason) : 'lirik tidak ditemukan untuk sumber ini' };
        await notify(sendMessage, `ℹ️ Lirik tidak tersedia: ${summary.lyrics.reason}. MP4/MP3 yang sudah terkirim tetap valid.${timed?.hint ? `\n${timed.hint}` : ''}`);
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
  const storedFiles = [summary.video, summary.audio].filter(row => row?.blocked === 'send_limit' || (row?.outboxPath && !freedPaths.has(row.outboxPath))).length;
  const freedNote = summary.freedBytes ? ` · 🧹 ${mb(summary.freedBytes)} MB dibersihkan dari server` : '';
  const summaryLine = `RINGKASAN ${sent.length ? `terkirim: ${sent.join(', ')}` : 'tidak ada file terkirim'}${failed.length ? ` · gagal: ${failed.join(', ')}` : ''} · ${mb((summary.video?.sizeBytes || 0) + (summary.audio?.sizeBytes || 0))} MB total${storedFiles ? ` · ${storedFiles} file tersimpan di server (lihat .riwayat / .bersihin)` : ''}${freedNote}.`;
  if (failed.length || progress) await notify(sendMessage, summaryLine);
  try { await services.sweepAfterJob?.(); } catch { /* sapuan bukan bagian hasil unduhan */ }
  return { ...summary, titleHint, source, cleanSource: clean(source) };
}
