import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validSource } from './naze-api.js';
import { getResourceLimits } from './resource-queue.js';

const exec = promisify(execFile);
const MAX_BYTES = 80 * 1024 * 1024;
const DEFAULT_ROOT = path.resolve('data/downloads');
const DOWNLOAD_TIMEOUT_MS = 120_000;

function isYouTube(url) {
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  return host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com');
}

function formatAttempts(audio) {
  return audio
    ? ['bestaudio/best', 'b']
    : ['best[ext=mp4]/best', 'bv*+ba/b', 'b'];
}

function detailFor(error) {
  return String(error?.stderr || error?.message || '')
    .replace(/https?:\/\/\S+/gi, '[tautan disamarkan]')
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]')
    .replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(-240);
}

function friendlyFailure(errors, source, audio) {
  const detail = detailFor(errors.at(-1));
  if (isYouTube(source) && /requested format is not available|no video formats found|sign in to confirm/i.test(detail)) {
    return 'YouTube tidak menampilkan stream yang bisa diambil untuk tautan ini. Bisa jadi videonya privat, dihapus, dibatasi wilayah/umur, atau ekstraktornya sedang berubah. Coba tautan video langsung `/watch` atau `/shorts` yang bisa diputar publik; setelah memperbarui yt-dlp, restart bot.';
  }
  if (/ffmpeg|ffprobe/i.test(detail) || (audio && /extract audio|postprocessing/i.test(detail))) {
    return 'yt-dlp perlu ffmpeg untuk mengubah hasil menjadi MP3/MP4. Pasang ffmpeg pada egg/host, lalu coba lagi.';
  }
  return `Unduhan lokal yt-dlp gagal${detail ? `: ${detail}` : ''}`;
}

async function run(url, audio, { execImpl = exec, rootDir = DEFAULT_ROOT, env = process.env } = {}) {
  const maxBytes = Math.min(MAX_BYTES, getResourceLimits().maxInputBytes);
  const source = validSource(url);
  const root = path.resolve(rootDir);
  await fs.mkdir(root, { recursive: true });
  const jobDir = path.join(root, `yt-${randomUUID()}`);
  await fs.mkdir(jobDir, { mode: 0o700 });
  const failures = [];
  try {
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
          timeout: DOWNLOAD_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true,
        });
        const file = String(stdout || '').trim().split(/\r?\n/).at(-1);
        const resolved = file ? path.resolve(file) : '';
        if (!resolved || !resolved.startsWith(`${attemptDir}${path.sep}`)) throw new Error('yt-dlp tidak menghasilkan berkas unduhan.');
        const stat = await fs.stat(resolved);
        if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) throw new Error('Hasil kosong atau melewati batas media server.');
        const ext = path.extname(resolved).toLowerCase();
        if (audio && ext !== '.mp3') throw new Error('yt-dlp belum menghasilkan MP3; pastikan ffmpeg terpasang.');
        if (!audio && !['.mp4', '.m4v'].includes(ext)) throw new Error('Format video hasil tidak didukung; pastikan ffmpeg terpasang.');
        return {
          buffer: await fs.readFile(resolved),
          mime: audio ? 'audio/mpeg' : 'video/mp4',
          title: path.basename(resolved, path.extname(resolved)),
        };
      } catch (error) {
        if (error?.code === 'ENOENT') {
          throw new Error('yt-dlp belum terpasang. Pterodactyl: jalankan `bash install-tools.sh --install` (Node.js 22+ dan ffmpeg harus tersedia di egg/host). Termux: `pkg install python ffmpeg` lalu `pip install -U "yt-dlp[default]"`.');
        }
        if (error?.killed) throw new Error('Unduhan lokal timeout (2 menit).');
        failures.push(error);
      }
    }
    throw new Error(friendlyFailure(failures, source, audio));
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

export const downloadLocalVideo = (url, options) => run(url, false, options);
export const downloadLocalMp3 = (url, options) => run(url, true, options);
