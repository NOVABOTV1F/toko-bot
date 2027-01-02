import { spawnSync } from 'node:child_process';
import { channelLimits, getFreeDiskBytes } from './resource-queue.js';
import { resolveCookieFile } from './local-downloader.js';
import { formatWait } from './download-throttle.js';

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

/** Label aman: hanya token target yang boleh muncul, bukan nilai lain. */
const activeImpersonateLabel = env => {
  const value = String(env.YT_DLP_IMPERSONATE || '').trim();
  return value && !/^(0|false|off|none)$/i.test(value) ? value.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) : 'KOSONG';
};

const flag = (name, value) => `${name}: ${String(value).trim() ? 'terisi' : 'KOSONG'}`;

/**
 * @param {object} options
 * @param {object} options.env environment (nilai tidak pernah ditampilkan)
 * @param {Function} options.probeImpl pelaksana perintah versi tool (bisa disuntik untuk tes)
 * @param {number|null} options.registeredCount jumlah pengguna WA terdaftar (opsional)
 */
export async function mediaReadiness({ env = process.env, probeImpl = defaultProbe, registeredCount = null, rootDir = process.cwd(), channel = 'telegram', throttle = null, now = () => Date.now() } = {}) {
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
  rows.push(`🔑 Layanan media online: ${flag('NAZE_API_KEY', env.NAZE_API_KEY)} · ${flag('DKEY_API_KEY', env.DKEY_API_KEY)} (isi di linadigital.env, restart setelahnya)`);
  const onlineOff = /^(0|false|off|none|no)$/i.test(String(env.DOWNLOAD_ONLINE || '').trim());
  const nazeOn = String(env.NAZE_API_KEY || '').trim() !== '' && !onlineOff;
  const lyricsOnMp3 = !/^(0|false|off|none|no)$/i.test(String(env.LYRICS_ON_MP3 ?? '1').trim());
  const cookies = resolveCookieFile(env);
  const cookieNote = cookies.status === 'on'
    ? `ON (${cookies.detail})`
    : cookies.status === 'missing' ? 'KOSONG (file tidak ditemukan)' : cookies.status === 'invalid' ? `INVALID (${cookies.detail})` : 'belum dipasang';
  const ytDlpReady = tools.find(([name]) => name === 'yt-dlp')?.[1]?.ok;
  rows.push(`🛤️ Jalur aktif: yt-dlp lokal ${ytDlpReady ? '✅ siap' : '❌ belum jalan'} · NaZe ${nazeOn ? 'AKTIF (fallback online)' : onlineOff ? 'DIMATIKAN (DOWNLOAD_ONLINE=off)' : 'tidak dipakai (key kosong)'} · cookies ${cookieNote} · target kualitas maks ${String(env.VIDEO_MAX_HEIGHT || '1080').replace(/[^0-9pPkK]/g, '')}p`);
  rows.push(`👤 Tanpa login: yt-dlp + cookies hanya untuk konten milik/berizin; video privat 16+ tetap bisa ditolak YouTube dari IP datacenter.`);
  rows.push(`🎯 YT_DLP_IMPERSONATE: ${activeImpersonateLabel(env)}`);
  rows.push(`🎼 Lirik: LRCLIB (API lirik terbuka) + sinkronisasi ESTIMASI bila hanya lirik polos yang ada · /play & /tt mengirim MP4 + MP3 + file .lrc, /lirik bisa berdiri sendiri${lyricsOnMp3 ? '' : ' · /mp3: lirik dimatikan (LYRICS_ON_MP3=off)'}.`);
  rows.push(`🧾 Tangga kualitas otomatis: 1080p → 720p → 480p → 360p → 240p → 144p (yang paling tinggi dan masih muat dikirim; "260p" tidak ada di YouTube/TikTok).`);
  rows.push(`👤 Owner WA: ${flag('OWNER_NUMBER', env.OWNER_NUMBER)} (format digit, contoh 628xxxxxxxxxx).`);
  rows.push(`📝 Mode bot: ${String(env.BOT_MODE || 'private').trim().toLowerCase()} · prefix ${String(env.BOT_PREFIX || '.').slice(0, 4)} · pendaftaran media: ${registeredCount == null ? 'tidak terbaca' : `${registeredCount} pengguna aktif`}.`);

  const impersonate = probeImpl(ytDlp, ['--impersonate', 'list']);
  const impersonateText = String(impersonate.out || impersonate.detail || '');
  const impersonateTargets = impersonate.ok
    ? impersonateText.split(/\r?\n/)
      .map(line => line.trim().split(/\s+/)[0])
      .filter(token => /^(chrome|safari|edge|firefox|opera|brave|vivaldi|tick|tor)[-_]/i.test(token))
    : [];
  const activeImpersonate = String(env.YT_DLP_IMPERSONATE || '').trim();

  const cooldowns = typeof throttle?.active === 'function' ? throttle.active() : [];
  if (cooldowns.length) {
    rows.push(`🚦 Jeda proteksi aktif (habis ditolak sumber): ${cooldowns.map(row => `${row.host} ±${formatWait(row.remainingMs)} (${row.kind})`).join(', ')}. Ini normal: bot berhenti menembak IP yang lagi diblokir supaya tidak makin lama.`);
  }
  if (missing.length) {
    rows.push(`⚠️ Penyebab paling mungkin: ${missing.join(', ')} belum terpasang di host. Jalankan "bash install-tools.sh --install" (atau apt install ffmpeg) lalu restart bot.`);
  } else {
    rows.push('ℹ️ Tool siap. Jika .play tetap gagal, perhatikan pesan per langkah (MP4/MP3/lirik): biasanya karena sumber privat, Community Post (bukan video), atau stream tidak tersedia.');
  }
  if (!missing.length) {
    if (impersonateTargets.length) {
      rows.push(activeImpersonate && !/^(0|false|off|none)$/i.test(activeImpersonate)
        ? `🎭 curl_cffi: ada (${impersonateTargets.length} target), bot pakai --impersonate ${activeImpersonate.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40)}`
        : `🎭 curl_cffi: ada (${impersonateTargets.length} target) tapi YT_DLP_IMPERSONATE kosong → isi "chrome-131" lalu restart supaya TikTok tidak kena 403`);
    } else {
      rows.push('🎭 curl_cffi: TIDAK ADA → TikTok/Shorts akan HTTP 403 (yt-dlp butuh browser impersonation). Pasang gratis: pipx inject yt-dlp curl_cffi, atau python3 -m pip install -U "yt-dlp[default]" curl_cffi. Cek ulang: yt-dlp --impersonate list');
    }
  }
  return { ok: missing.length === 0, missing, tools, limits, freeDisk, impersonateTargets, cookies, nazeOn, onlineOff, lyricsOnMp3, cooldowns, rows };
}

export function formatMediaReadiness(report) {
  return report.rows.join('\n');
}
