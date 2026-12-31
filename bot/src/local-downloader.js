import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validSource } from './naze-api.js';
import { getResourceLimits } from './resource-queue.js';

const exec = promisify(execFile);
const DEFAULT_ROOT = path.resolve('data/downloads');

function isYouTube(url) {
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  return host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com');
}

function formatAttempts(audio) {
  // Fallback bertingkat: error "Requested format is not available" dicoba dengan selector lain.
  return audio
    ? ['bestaudio/best', 'ba/b', 'b']
    : ['best[ext=mp4]/best', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]', 'bv*+ba/b', 'b'];
}

function detailFor(error) {
  return String(error?.stderr || error?.message || '')
    .replace(/https?:\/\/\S+/gi, '[tautan disamarkan]')
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]')
    .replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(-240);
}

function friendlyFailure(errors, source, audio, limits) {
  const detail = detailFor(errors.at(-1));
  if (/requested format is not available/i.test(detail)) {
    return `Stream yang diminta tidak tersedia untuk tautan ini (semua format fallback yt-dlp sudah dicoba). Kemungkinan video privat, dihapus, dibatasi wilayah/umur, atau hanya tersedia format yang tidak bisa digabung di server. ${audio ? 'Coba tautan lain atau format MP4.' : 'Coba tautan lain.'}`;
  }
  if (isYouTube(source) && /no video formats found|sign in to confirm|age.?restrict/i.test(detail)) {
    return 'YouTube tidak menampilkan stream yang bisa diambil untuk tautan ini. Bisa jadi videonya privat, dihapus, dibatasi wilayah/umur, atau ekstraktornya sedang berubah. Coba video publik lain sebagai tes.';
  }
  if (/ffmpeg|ffprobe/i.test(detail) || (audio && /extract audio|postprocessing/i.test(detail))) {
    return 'yt-dlp perlu ffmpeg untuk mengubah hasil menjadi MP3/MP4. Pasang ffmpeg pada egg/host (bash install-tools.sh --install), lalu coba lagi.';
  }
  if (/max-filesize|filesize exceeds/i.test(detail)) {
    return `Hasil unduhan melebihi batas server ${limits.maxDownloadMb} MB. Coba sumber yang lebih pendek/rendah resolusi.`;
  }
  return `Unduhan lokal yt-dlp gagal${detail ? `: ${detail}` : ''}`;
}

/** Metadata ringan sebelum unduhan (durasi + judul) supaya MP3 kepanjangan dibatalkan lebih awal. */
async function probeSource(source, { env = process.env, execImpl = exec, isYouTubeUrl = isYouTube(source) } = {}) {
  const bin = String(env.YT_DLP_PATH || 'yt-dlp').trim() || 'yt-dlp';
  const args = ['--no-playlist', '--skip-download', '--no-warnings', '--print', '%(duration)s\t%(title)s\t%(filesize)s'];
  if (isYouTubeUrl) args.push('--js-runtimes', 'node');
  args.push(source);
  const { stdout } = await execImpl(bin, args, {
    timeout: Number(env.DOWNLOAD_PROBE_TIMEOUT_MS || 45000), maxBuffer: 256 * 1024, windowsHide: true,
  });
  const line = String(stdout || '').trim().split(/\r?\n/).at(-1) || '';
  const [durationRaw, titleRaw, sizeRaw] = line.split('\t');
  const durationSeconds = Number(durationRaw);
  const sizeBytes = Number(sizeRaw);
  return {
    durationSeconds: Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : null,
    title: titleRaw && titleRaw !== 'NA' ? String(titleRaw).slice(0, 240) : '',
    sizeBytes: Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : null,
  };
}

export function explainSendLimit(sizeBytes, limits = getResourceLimits()) {
  const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1);
  if (sizeBytes > limits.sendLimitMb * 1024 * 1024) {
    return `File ${mb(sizeBytes)} MB melebihi batas kirim bot ${limits.sendLimitMb} MB. Server menyimpan hasil di folder unduhan sementara; kirim ulang sumber yang lebih pendek atau ambil manual lewat panel.`;
  }
  if (sizeBytes > limits.maxDownloadMb * 1024 * 1024) {
    return `File ${mb(sizeBytes)} MB melewati target maksimum ${limits.maxDownloadMb} MB dan dibatalkan sebelum penuh di disk.`;
  }
  return `File ${mb(sizeBytes)} MB (batas kirim bot ${limits.sendLimitMb} MB, target server ${limits.maxDownloadMb} MB).`;
}

async function run(url, audio, { execImpl = exec, probeImpl, rootDir = DEFAULT_ROOT, env = process.env, logger = console, onDurationBlocked } = {}) {
  const limits = getResourceLimits(env);
  const maxBytes = limits.maxDownloadBytes;
  const source = validSource(url);
  const timeoutMs = Number(env.DOWNLOAD_TIMEOUT_MS || (audio ? 240000 : 300000));
  const root = path.resolve(rootDir);
  await fs.mkdir(root, { recursive: true });
  const jobDir = path.join(root, `yt-${randomUUID()}`);
  await fs.mkdir(jobDir, { mode: 0o700 });
  const failures = [];
  let probe = null;
  try {
    // Preflight: batalkan MP3 yang durasinya melewati batas sebelum bandwidth terpakai.
    const useRealExec = execImpl === exec;
    if (probeImpl || useRealExec) {
      try {
        probe = await (probeImpl || (options => probeSource(source, options)))({ env, execImpl, isYouTubeUrl: isYouTube(source) });
      } catch (error) {
        if (error?.code === 'ENOENT') {
          throw new Error('yt-dlp belum terpasang. Pterodactyl: jalankan `bash install-tools.sh --install` (Node.js 22+ dan ffmpeg harus tersedia di egg/host). Termux: `pkg install yt-dlp ffmpeg nodejs`.');
        }
        probe = null; // metadata tidak tersedia -> lanjut, ukuran tetap diverifikasi setelah unduh
      }
    }
    if (audio && probe?.durationSeconds) {
      const capSeconds = limits.maxAudioMinutes * 60;
      if (probe.durationSeconds > capSeconds) {
        const minutes = Math.ceil(probe.durationSeconds / 60);
        const error = new Error(`Durasi sumber ${minutes} menit melewati batas MP3 ${limits.maxAudioMinutes} menit. Unduhan dibatalkan dan file sementara dibersihkan.`);
        error.code = 'MP3_DURATION_LIMIT';
        error.durationSeconds = probe.durationSeconds;
        await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
        await Promise.resolve(onDurationBlocked?.({ source, durationSeconds: probe.durationSeconds, limitMinutes: limits.maxAudioMinutes })).catch(() => {});
        logger.warn?.(`[unduh] MP3 dibatasi durasi ${minutes}m > ${limits.maxAudioMinutes}m`);
        throw error;
      }
    }
    for (const [index, selector] of formatAttempts(audio).entries()) {
      const attemptDir = path.join(jobDir, String(index + 1));
      await fs.mkdir(attemptDir, { mode: 0o700 });
      const template = path.join(attemptDir, '%(id)s.%(ext)s');
      const args = [
        '--no-playlist', '--no-progress', '--max-filesize', String(maxBytes),
        '--socket-timeout', '25', '--retries', '1', '-f', selector,
        '-o', template, '--print', 'after_move:filepath',
      ];
      if (isYouTube(source)) args.push('--js-runtimes', 'node');
      if (audio) args.push('-x', '--audio-format', 'mp3', '--audio-quality', '128K');
      else args.push('--merge-output-format', 'mp4');
      args.push(source);

      try {
        const { stdout } = await execImpl(env.YT_DLP_PATH || 'yt-dlp', args, {
          timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true,
        });
        const file = String(stdout || '').trim().split(/\r?\n/).at(-1);
        const resolved = file ? path.resolve(file) : '';
        if (!resolved || !resolved.startsWith(`${attemptDir}${path.sep}`)) throw new Error('yt-dlp tidak menghasilkan berkas unduhan.');
        const stat = await fs.stat(resolved);
        if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) throw new Error(`Hasil kosong atau melewati batas ${Math.round(maxBytes / 1024 / 1024)} MB.`);
        const ext = path.extname(resolved).toLowerCase();
        if (audio && ext !== '.mp3') throw new Error('yt-dlp belum menghasilkan MP3; pastikan ffmpeg terpasang.');
        if (!audio && !['.mp4', '.m4v'].includes(ext)) throw new Error('Format video hasil tidak didukung; pastikan ffmpeg terpasang.');
        return {
          buffer: await fs.readFile(resolved),
          mime: audio ? 'audio/mpeg' : 'video/mp4',
          title: probe?.title || path.basename(resolved, path.extname(resolved)),
          sizeBytes: stat.size,
          durationSeconds: probe?.durationSeconds ?? null,
          exceedsSendLimit: stat.size > limits.sendLimitMb * 1024 * 1024,
          sendLimitNotice: explainSendLimit(stat.size, limits),
          formatSelector: selector,
        };
      } catch (error) {
        if (error?.code === 'ENOENT') {
          throw new Error('yt-dlp belum terpasang. Pterodactyl: jalankan `bash install-tools.sh --install` (Node.js 22+ dan ffmpeg harus tersedia di egg/host). Termux: `pkg install yt-dlp ffmpeg nodejs`.');
        }
        if (error?.code === 'MP3_DURATION_LIMIT') throw error;
        if (error?.killed) throw new Error(`Unduhan lokal melewati batas waktu ${Math.round(timeoutMs / 1000)} detik.`);
        failures.push(error);
        // attempt yang gagal dibersihkan, jobDir dibersihkan total di finally
        await fs.rm(attemptDir, { recursive: true, force: true }).catch(() => {});
      }
    }
    throw new Error(friendlyFailure(failures, source, audio, limits));
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

export const downloadLocalVideo = (url, options) => run(url, false, options);
export const downloadLocalMp3 = (url, options) => run(url, true, options);
export const probeDownloadSource = (url, options = {}) => {
  const source = validSource(url);
  return probeSource(source, options);
};
