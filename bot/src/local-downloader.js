import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validSource } from './naze-api.js';
import { channelLimits } from './resource-queue.js';

const exec = promisify(execFile);
const DEFAULT_ROOT = path.resolve('data/downloads');
const OUTBOX_DIRNAME = 'outbox';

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

// Tangga kualitas video otomatis supaya file tetap bisa dikirim bot (batas Telegram 50 MB).
export const VIDEO_QUALITY_LADDER = ['720', '480', '360', '240'];
export function videoLadderSelectors(heights = VIDEO_QUALITY_LADDER) {
  return heights.map(h => `best[ext=mp4][height<=${h}]/best[height<=${h}],best[ext=mp4][height<=${h}]/best[height<=${h}]`);
}
/** Perkiraan bitrate MP3 (Kbps) agar hasil muat di bawah batas aman kirim. */
export function audioQualityForDuration(durationSeconds, sendSafeBytes) {
  const seconds = Number(durationSeconds);
  const safe = Number(sendSafeBytes);
  if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(safe) || safe <= 0) return null;
  const kbps = Math.floor((safe * 8) / seconds / 1000) - 4;
  if (!Number.isFinite(kbps) || kbps < 32) return null; // di bawah 32 Kbps hasilnya sudah tidak layak
  return `${Math.min(192, kbps)}K`;
}
const NOISE = /\s*(?:\[\w[\w.-]*\]\s*)?(?:ERROR|WARNING|DEBUG|INFO):\s*/gi;

/** Aman untuk user: buang baris log yt-dlp mentah, token, dan URL, sisakan inti pesan. */
export function detailFor(error) {
  return String(error?.stderr || error?.stdout || error?.message || '')
    .replace(/https?:\/\/\S+/gi, '[tautan disamarkan]')
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]')
    .replace(/\b[0-9a-f]{32,40}\b/gi, '[id disamarkan]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(NOISE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(-240);
}

/**
 * Klasifikasi kegagalan yt-dlp jadi pesan yang bisa ditindaklanjuti.
 * Dipakai juga oleh diagnose & bot supaya user tidak pernah melihat stderr mentah.
 * Entri baru: { pattern, kind, user, owner } (user = boleh dikirim ke chat, owner = catatan internal).
 */
export const DOWNLOAD_FAILURE_KINDS = [
  {
    pattern: /no impersonate target is available|impersonation|curl_cffi|missing optional dependenc/i,
    kind: 'IMPERSONATION',
    user: 'Sumber ini menolak bot (butuh komponen curl_cffi di server, belum dipasang). TikTok/Shorts sering balas 403. Coba tautan YouTube.',
    owner: 'Pasang curl_cffi ke environment yt-dlp: deteksi `command -v yt-dlp; python3 -m pip show yt-dlp | head -3; pipx list | grep -i yt-dlp`, lalu `pipx inject yt-dlp curl_cffi` (pipx) atau `python3 -m pip install -U "yt-dlp[default]" curl_cffi` (pip). Verifikasi: `yt-dlp --impersonate list` lalu set YT_DLP_IMPERSONATE=chrome-131 dan restart bot.',
  },
  {
    pattern: /http error 403|403 forbidden|got http error 403/i,
    kind: 'BLOCKED_403',
    user: 'Sumber menolak akses (HTTP 403). Untuk TikTok/Shorts biasanya server belum punya curl_cffi. Coba tautan publik lain.',
    owner: 'Cek `node scripts/diagnose-toko.js` bagian KOMPONEN UNDUH; pasang curl_cffi lalu set YT_DLP_IMPERSONATE.',
  },
  {
    pattern: /http error 429|too many requests|rate limit/i,
    kind: 'RATE_LIMIT',
    user: 'Sumber lagi membatasi permintaan (terlalu sering). Tunggu beberapa menit lalu coba lagi, ya.',
    owner: 'Rate limit dari sisi sumber; pertimbangkan jeda antar job lewat resource-queue.',
  },
  {
    pattern: /video unavailable|not a valid url|page could not be found|item is unavailable|private video|login required|sign in to confirm/i,
    kind: 'SOURCE_UNAVAILABLE',
    user: 'Tautan tidak bisa diambil: mungkin privat, dihapus, butuh login, atau bukan video langsung (mis. Community Post).',
    owner: 'Minta user kirim tautan video/posting yang berisi video tertanam.',
  },
  {
    pattern: /temporary failure in name resolution|enotfound|eai_again|network is unreachable|econnreset|etimedout|socket hang up/i,
    kind: 'NETWORK',
    user: 'Server sedang tidak bisa menghubungi sumber itu (masalah jaringan/DNS). Coba lagi sebentar.',
    owner: 'Cek keluar DNS/HTTPS dari server: `node scripts/diagnose-toko.js --online`.',
  },
  {
    pattern: /unsupported url|extractor.*not found|no extractor|unable to extract/i,
    kind: 'UNSUPPORTED',
    user: 'Sumber ini belum didukung downloader. Yang sudah dicoba: YouTube (termasuk Shorts), TikTok, dan host umum lain.',
    owner: 'Kalau host ini perlu didukung, cek `yt-dlp --list-extractors | grep -i <host>` dan upgrade yt-dlp.',
  },
];

/**
 * Kembalikan { kind, user, owner, detail } untuk satu stderr/message yt-dlp.
 * Pencocokan pola memakai teks penuh (detail hanya untuk log, sudah disanitasi).
 */
export function classifyDownloadFailure(error) {
  const raw = String(error?.stderr || error?.stdout || error?.message || error || '');
  const detail = detailFor(error);
  for (const entry of DOWNLOAD_FAILURE_KINDS) {
    if (entry.pattern.test(raw) || entry.pattern.test(detail)) return { ...entry, detail };
  }
  return { kind: 'UNKNOWN', user: null, owner: null, detail };
}

/** Pesan aman untuk user; tidak pernah berisi stderr mentah atau jejak error. */
export function friendlyDownloadFailure(error, fallback = 'Unduhan lokal gagal. Coba tautan publik lain, atau kirim tautan YouTube/Shorts sebagai tes.') {
  const info = classifyDownloadFailure(error);
  return info.user || fallback;
}

function rawDetailFor(errors) {
  return (errors || []).map(error => String(error?.stderr || error?.stdout || error?.message || '')).join('\n').slice(-6000);
}

function friendlyFailure(errors, source, audio, limits, logger = console) {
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
  if (/max-filesize|filesize exceeds|melewati batas/i.test(detail)) {
    const cap = audio ? limits.maxAudioMb : limits.maxVideoMb;
    const via = limits.channel === 'whatsapp' ? 'WhatsApp' : 'Telegram';
    const hint = !audio && limits.channel !== 'whatsapp' ? ' Untuk video yang lebih besar, pakai bot WhatsApp atau minta audio saja (.mp3).' : '';
    return `Tidak ada stream yang muat di batas ${via} ${cap} MB. Coba sumber yang lebih pendek atau resolusi lebih rendah.${hint}`;
  }
  const info = classifyDownloadFailure({ stderr: rawDetailFor(errors) });
  if (info.kind !== 'UNKNOWN') {
    logger.warn?.(`[unduh] ${info.kind}: ${info.detail.slice(0, 160)}`);
    return info.user;
  }
  // Path lama: pesan yang sudah kita kenal tetap diprioritaskan di atas klasifikasi umum.
  logger.warn?.(`[unduh] kegagalan tidak terklasifikasi: ${info.detail.slice(0, 160)}`);
  return 'Unduhan lokal yt-dlp gagal karena alasan yang belum dikenali. Tautan, ukuran, dan format sudah dicoba. Coba sumber publik lain atau laporkan ke owner (log server menyimpan detailnya).';
}


/** Metadata ringan sebelum unduhan (durasi + judul) supaya pembatalan dini hemat bandwidth. */
async function probeSource(source, { env = process.env, execImpl = exec, isYouTubeUrl = isYouTube(source) } = {}) {
  const bin = String(env.YT_DLP_PATH || 'yt-dlp').trim() || 'yt-dlp';
  const args = ['--no-playlist', '--skip-download', '--no-warnings', '--print', '%(duration)s\t%(title)s\t%(filesize)s'];
  const impersonate = String(env.YT_DLP_IMPERSONATE || '').trim();
  if (impersonate && !/^(0|false|off|none)$/i.test(impersonate)) args.push('--impersonate', impersonate);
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

export function explainSendLimit(sizeBytes, limits = channelLimits('telegram'), kind = 'file') {
  const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1);
  const capMb = kind === 'mp3' ? limits.maxAudioMb : kind === 'mp4' ? limits.maxVideoMb : limits.maxDownloadMb;
  const via = limits.channel === 'whatsapp' ? 'WhatsApp' : 'bot Telegram';
  if (sizeBytes > limits.sendLimitMb * 1024 * 1024) {
    return `File ${mb(sizeBytes)} MB melebihi batas kirim ${via} ${limits.sendLimitMb} MB. Hasil disimpan di folder unduhan server (lihat .riwayat); kirim ulang sumber yang lebih pendek atau minta versi audio saja.`;
  }
  if (sizeBytes > capMb * 1024 * 1024) {
    return `File ${mb(sizeBytes)} MB melewati target maksimum ${capMb} MB dan dibatalkan sebelum penuh di disk.`;
  }
  return `File ${mb(sizeBytes)} MB (batas kirim bot ${limits.sendLimitMb} MB, target server ${capMb} MB).`;
}

export function isInsideRoot(root, target) {
  const base = path.resolve(root), file = path.resolve(target);
  return file !== base && file.startsWith(`${base}${path.sep}`);
}

/** Hapus SATU file hasil unduhan; ditolak kalau di luar folder unduhan atau berupa file sensitif. */
export async function deleteDownloadedFile(file, { rootDir = DEFAULT_ROOT } = {}) {
  const root = path.resolve(rootDir);
  const target = path.resolve(String(file || ''));
  if (!file || !isInsideRoot(root, target)) throw new Error('Lokasi file di luar folder unduhan; penghapusan ditolak.');
  if (/(^|[._])(env|key|pem|p12)$/i.test(target) || /(^|\/)\.env/i.test(target)) throw new Error('File konfigurasi tidak boleh dihapus dari jalur ini.');
  const stat = await fs.stat(target).catch(() => null);
  if (!stat) return { removed: false, freedBytes: 0, reason: 'file sudah tidak ada' };
  if (!stat.isFile()) throw new Error('Hanya file hasil unduhan yang boleh dihapus, bukan folder.');
  await fs.unlink(target);
  return { removed: true, freedBytes: stat.size };
}

async function run(url, audio, { execImpl = exec, probeImpl, rootDir = DEFAULT_ROOT, env = process.env, logger = console, onDurationBlocked, channel = 'telegram' } = {}) {
  const limits = channelLimits(channel, env);
  const capBytes = audio ? limits.maxAudioBytes : limits.maxVideoBytes;
  const capMb = audio ? limits.maxAudioMb : limits.maxVideoMb;
  const source = validSource(url);
  const timeoutMs = Number(env.DOWNLOAD_TIMEOUT_MS || (audio ? 240000 : 300000));
  const root = path.resolve(rootDir);
  const outbox = path.join(root, OUTBOX_DIRNAME);
  await fs.mkdir(root, { recursive: true });
  const jobDir = path.join(root, `yt-${randomUUID()}`);
  await fs.mkdir(jobDir, { mode: 0o700 });
  const failures = [];
  let probe = null;
  let archived = null; // file besar yang disimpan permanen di outbox (tidak dimuat ke RAM)
  const archiveFile = async (file, sizeBytes, title) => {
    await fs.mkdir(outbox, { recursive: true, mode: 0o700 });
    const stored = path.join(outbox, `${randomUUID()}${path.extname(file) || (audio ? '.mp3' : '.mp4')}`);
    await fs.copyFile(file, stored);
    await fs.chmod(stored, 0o600).catch(() => {});
    return { path: stored, sizeBytes, title, kind: audio ? 'mp3' : 'mp4' };
  };
  try {
    // Preflight: batalkan sumber yang melewati batas durasi/ukuran sebelum bandwidth terpakai.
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
    const plan = [];
    for (const selector of formatAttempts(audio)) plan.push({ selector, label: selector });
    if (!audio) for (const selector of videoLadderSelectors()) plan.push({ selector, label: 'turun-kualitas', capped: true });
    const fitBytes = limits.sendSafeBytes;
    const runSelector = async (entry, index, audioQuality) => {
      const attemptDir = path.join(jobDir, String(index + 1));
      await fs.mkdir(attemptDir, { mode: 0o700 });
      const template = path.join(attemptDir, '%(id)s.%(ext)s');
      const args = [
        '--no-playlist', '--no-progress', '--max-filesize', String(capBytes),
        '--socket-timeout', '25', '--retries', '1', '-f', entry.selector,
        '-o', template, '--print', 'after_move:filepath',
      ];
      const impersonate = String(env.YT_DLP_IMPERSONATE || '').trim();
      if (impersonate && !/^(0|false|off|none)$/i.test(impersonate)) args.push('--impersonate', impersonate);
      if (isYouTube(source)) args.push('--js-runtimes', 'node');
      if (audio) args.push('-x', '--audio-format', 'mp3', '--audio-quality', audioQuality || String(env.MP3_AUDIO_QUALITY || '128K'));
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
        if (!stat.isFile() || stat.size <= 0 || stat.size > capBytes) throw new Error(`Hasil kosong atau melewati batas ${capMb} MB.`);
        const ext = path.extname(resolved).toLowerCase();
        if (audio && ext !== '.mp3') throw new Error('yt-dlp belum menghasilkan MP3; pastikan ffmpeg terpasang.');
        if (!audio && !['.mp4', '.m4v'].includes(ext)) throw new Error('Format video hasil tidak didukung; pastikan ffmpeg terpasang.');
        return { resolved, stat, ext, attemptDir };
      } catch (error) {
        if (error?.code === 'ENOENT') {
          throw new Error('yt-dlp belum terpasang. Pterodactyl: jalankan `bash install-tools.sh --install` (Node.js 22+ dan ffmpeg harus tersedia di egg/host). Termux: `pkg install yt-dlp ffmpeg nodejs`.');
        }
        if (error?.code === 'MP3_DURATION_LIMIT') throw error;
        if (error?.killed) throw new Error(`Unduhan lokal melewati batas waktu ${Math.round(timeoutMs / 1000)} detik.`);
        failures.push(error);
        await fs.rm(attemptDir, { recursive: true, force: true }).catch(() => {});
        return null;
      }
    };

    const finish = async ({ resolved, stat, title }, { qualityNote } = {}) => {
      const sizeBytes = stat.size;
      const fitsSend = sizeBytes <= limits.sendLimitMb * 1024 * 1024;
      const base = {
        mime: audio ? 'audio/mpeg' : 'video/mp4',
        title: title || probe?.title || path.basename(resolved, path.extname(resolved)),
        sizeBytes,
        durationSeconds: probe?.durationSeconds ?? null,
        exceedsSendLimit: !fitsSend,
        sendLimitNotice: explainSendLimit(sizeBytes, limits, audio ? 'mp3' : 'mp4'),
        archivedSizeBytes: archived?.sizeBytes || null,
        archivedPath: archived?.path || null,
        qualityNote: qualityNote || null,
      };
      if (!fitsSend) {
        // File di atas batas kirim channel tidak dimuat ke RAM; disimpan permanen di outbox.
        archived = archived || await archiveFile(resolved, sizeBytes, base.title);
        return { ...base, archivedSizeBytes: archived.sizeBytes, archivedPath: archived.path, buffer: null, outboxPath: archived.path, formatSelector: null };
      }
      // Jujur: WhatsApp jarang menolak, tapi sebagian akun/perangkat punya batas upload lebih kecil.
      const waCaveat = fitsSend && limits.channel === 'whatsapp' && !audio && sizeBytes > 100 * 1024 * 1024
        ? `${qualityNote ? qualityNote + ' ' : ''}File ${Math.round(sizeBytes / 1024 / 1024)} MB: sebagian akun WhatsApp menolak video sebesar ini; kalau kirim gagal, salinan tetap ada di server (lihat .riwayat).`
        : qualityNote;
      return { ...base, qualityNote: waCaveat || null, buffer: await fs.readFile(resolved), formatSelector: null };
    };

    const kbps = value => Number(String(value || '').replace(/[^0-9]/g, '')) || 0;
    const fitMb = Math.round(fitBytes / 1024 / 1024);
    // MP3: kalau durasi diketahui, pilih bitrate yang hasilnya kemungkinan sudah muat di bawah batas kirim.
    let preferredQuality = String(env.MP3_AUDIO_QUALITY || '128K');
    if (audio) {
      const fitted = audioQualityForDuration(probe?.durationSeconds, fitBytes);
      if (fitted && kbps(fitted) < kbps(preferredQuality)) preferredQuality = fitted;
    }

    // 1) Percobaan format utama.
    let oversize = null;
    for (const [index, entry] of plan.entries()) {
      if (entry.capped) break;
      const ok = await runSelector(entry, index, audio ? preferredQuality : undefined);
      if (!ok) continue;
      if (ok.stat.size <= fitBytes) return { ...(await finish(ok, { qualityNote: kbps(preferredQuality) && kbps(preferredQuality) < 128 ? `Bitrate dipilih ${preferredQuality} agar muat di bawah ${fitMb} MB.` : null })), formatSelector: entry.selector };
      if (!oversize || ok.stat.size < oversize.stat.size) oversize = ok;
      if (audio) break; // MP3: tangga kualitas berupa bitrate, bukan resolusi
    }

    // 2) Hasil utama terlalu besar untuk dikirim bot: arsipkan, lalu coba versi ringan supaya tetap terkirim.
    if (oversize) {
      const heavyMb = Math.round(oversize.stat.size / 1024 / 1024);
      let lighter = null;
      if (audio && enabledFlag(env.MP3_AUTO_BITRATE, true)) {
        const lower = `${Math.max(32, Math.floor(kbps(preferredQuality) / 2))}K`;
        for (const [offset, entry] of formatAttempts(true).entries()) {
          const ok = await runSelector(entry, 100 + offset, lower);
          if (!ok) continue;
          if (ok.stat.size <= fitBytes) { lighter = { ok, note: `Bitrate diturunkan ke ${lower}` }; break; }
          await fs.rm(ok.attemptDir, { recursive: true, force: true }).catch(() => {});
        }
      } else if (!audio && enabledFlag(env.VIDEO_AUTO_DOWNGRADE, true)) {
        for (const entry of plan.filter(e => e.capped)) {
          const ok = await runSelector(entry, plan.indexOf(entry));
          if (!ok) continue;
          const height = entry.selector.match(/height<=\s*(\d+)/)?.[1] || 'lebih rendah';
          if (ok.stat.size <= fitBytes) { lighter = { ok, note: `Kualitas diturunkan ke ${height}p` }; break; }
          await fs.rm(ok.attemptDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      if (lighter) {
        archived = await archiveFile(oversize.resolved, oversize.stat.size, probe?.title || '');
        logger.info?.(`[unduh] ${audio ? 'MP3' : 'MP4'} ${heavyMb} MB > batas kirim ${limits.sendLimitMb} MB; ${lighter.note.toLowerCase()} dikirim, arsip ${archived.sizeBytes ? Math.round(heavyMb) : 0} MB disimpan`);
        return {
          ...(await finish(lighter.ok, { qualityNote: `${lighter.note} agar muat di bawah ${fitMb} MB. Versi ${heavyMb} MB tersimpan di server (hapus lewat .riwayat).` })),
          formatSelector: audio ? formatAttempts(true)[0] : entrySelector(plan, lighter.ok),
        };
      }
      return { ...(await finish(oversize)), formatSelector: null };
    }
    throw new Error(friendlyFailure(failures, source, audio, limits, logger));
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  }
}

function entrySelector(plan, ok) {
  const dir = Number(path.basename(ok.attemptDir));
  return Number.isFinite(dir) ? (plan.find((entry, index) => String(index + 1) === String(dir))?.selector || null) : null;
}
function enabledFlag(value, fallback) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  return !['0', 'false', 'no', 'off'].includes(raw);
}

export const downloadLocalVideo = (url, options = {}) => run(url, false, options);
export const downloadLocalMp3 = (url, options = {}) => run(url, true, options);
export const probeDownloadSource = (url, options = {}) => {
  const source = validSource(url);
  return probeSource(source, options);
};
