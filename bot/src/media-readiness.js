import { spawnSync } from 'node:child_process';
import { channelLimits, getFreeDiskBytes } from './resource-queue.js';

// Diagnostik "kenapa .play gagal" tanpa membocorkan rahasia.
// Yang ditampilkan hanya: ada/tidaknya tool, versi, ruang disk, batas aktif,
// dan flag konfigurasi (terisi/kosong saja, NAMA variabel, BUKAN isinya).

const mb = bytes => (Number(bytes || 0) / 1024 / 1024).toFixed(1);

function defaultProbe(command, args) {
  try {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: 15000, windowsHide: true });
    if (result.error) return { ok: false, code: result.error.code || 'spawn-gagal', detail: String(result.error.message || '').slice(0, 120) };
    if (result.status !== 0) return { ok: false, code: `keluar-${result.status}`, detail: String(result.stderr || result.stdout || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120) };
    return { ok: true, detail: String(result.stdout || '').trim().split(/\r?\n/)[0].slice(0, 120) };
  } catch (error) {
    return { ok: false, code: 'gagal', detail: String(error?.message || error).slice(0, 120) };
  }
}

const flag = (name, value) => `${name}: ${String(value).trim() ? 'terisi' : 'KOSONG'}`;

/**
 * @param {object} options
 * @param {object} options.env environment (nilai tidak pernah ditampilkan)
 * @param {Function} options.probeImpl pelaksana perintah versi tool (bisa disuntik untuk tes)
 * @param {number|null} options.registeredCount jumlah pengguna WA terdaftar (opsional)
 */
export async function mediaReadiness({ env = process.env, probeImpl = defaultProbe, registeredCount = null, rootDir = process.cwd(), channel = 'telegram' } = {}) {
  const limits = channelLimits(channel, env);
  const ytDlp = String(env.YT_DLP_PATH || 'yt-dlp').trim() || 'yt-dlp';
  const ffmpeg = String(env.FFMPEG_PATH || 'ffmpeg').trim() || 'ffmpeg';
  const ffprobe = String(env.FFPROBE_PATH || 'ffprobe').trim() || 'ffprobe';
  const tools = [
    ['yt-dlp', probeImpl(ytDlp, ['--version'])],
    ['ffmpeg', probeImpl(ffmpeg, ['-version'])],
    ['ffprobe', probeImpl(ffprobe, ['-version'])],
  ];
  let freeDisk = null;
  try { freeDisk = await getFreeDiskBytes(rootDir); } catch { /* tidak semua host mendukung statfs */ }

  const missing = tools.filter(([, result]) => !result.ok).map(([name]) => name);
  const rows = [];
  rows.push('🔧 KESIAPAN DOWNLOADER');
  for (const [name, result] of tools) {
    rows.push(result.ok ? `  ✅ ${name}: ${result.detail || 'tersedia'}` : `  ❌ ${name}: tidak jalan (${result.code}${result.detail ? ` · ${result.detail}` : ''})`);
  }
  rows.push(`💾 Disk kosong: ${freeDisk == null ? 'tidak terbaca' : `${mb(freeDisk)} MB`} (minimal aman ${mb(limits.minFreeDiskBytes)} MB)`);
  rows.push(`🚧 Batas (${limits.channel === 'whatsapp' ? 'WhatsApp' : 'Telegram'}): worker ${limits.maxActiveJobs}, antrean maks ${limits.maxQueuedJobs}, MP3 maks ${limits.maxAudioMb ?? limits.maxDownloadMb} MB (${limits.maxAudioMinutes} menit), MP4 maks ${limits.maxVideoMb ?? limits.maxDownloadMb} MB, kirim ${limits.sendLimitMb} MB${limits.smokeTest ? ' · SMOKE_TEST_MODE aktif (batas kecil)' : ''}.`);
  rows.push(`👤 Owner WA: ${flag('OWNER_NUMBER', env.OWNER_NUMBER)} (format digit, contoh 628xxxxxxxxxx).`);
  rows.push(`📝 Mode bot: ${String(env.BOT_MODE || 'private').trim().toLowerCase()} · prefix ${String(env.BOT_PREFIX || '.').slice(0, 4)} · pendaftaran media: ${registeredCount == null ? 'tidak terbaca' : `${registeredCount} pengguna aktif`}.`);

  if (missing.length) {
    rows.push(`⚠️ Penyebab paling mungkin: ${missing.join(', ')} belum terpasang di host. Jalankan "bash install-tools.sh --install" (atau apt install ffmpeg) lalu restart bot.`);
  } else {
    rows.push('ℹ️ Tool siap. Jika .play tetap gagal, perhatikan pesan per langkah (MP4/MP3/lirik): biasanya karena sumber privat, Community Post (bukan video), atau stream tidak tersedia.');
  }
  return { ok: missing.length === 0, missing, tools, limits, freeDisk, rows };
}

export function formatMediaReadiness(report) {
  return report.rows.join('\n');
}
