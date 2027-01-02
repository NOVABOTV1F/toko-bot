// Helper murni untuk kualitas & metadata hasil unduhan (tidak memanggil yt-dlp, tanpa state).
// Dipakai local-downloader.js, download-flow.js, media-readiness.js, dan agen Telegram/WhatsApp
// supaya "HD", "durasi", dan "ukuran" punya satu tafsir yang sama.
//
// Kenapa perlu: yt-dlp `best[ext=mp4]` itu stream *progressive* YouTube yang mentok di 720p.
// Untuk 1080p ke atas wajib gabungan video-only + audio-only (bv*+ba) lalu di-mux ffmpeg.
// Di Telegram Bot API file di atas 50 MB pasti ditolak, jadi "HD terbaik" = HD tertinggi yang
// perkiraan ukurannya masih muat di bawah batas aman kirim.

/** Perkiraan bitrate total (Mbps: video + audio) per tinggi video; angka konservatif YouTube/TikTok. */
export const VIDEO_BITRATE_MBPS = { 2160: 11, 1440: 6, 1080: 3.2, 720: 1.5, 480: 0.9, 360: 0.5, 240: 0.3, 144: 0.18 };

/** Tangga standar saat durasi tidak diketahui: tetap turun sampai 144p supaya "pasti muat dikirim". */
export const DEFAULT_VIDEO_LADDER = [720, 480, 360, 240, 144];

/** Semua tinggi yang dikenal, urut turun. 144p = muat terakhir biar video panjang tetap bisa terkirim. */
export const ALL_VIDEO_HEIGHTS = [2160, 1440, 1080, 720, 480, 360, 240, 144];

/** Tinggi terkecil yang masih mau dicoba bot. */
export const LOWEST_VIDEO_HEIGHT = 144;

/** Alias token kualitas yang boleh ditulis user di perintah. */
export const QUALITY_PRESETS = { sd: 480, hd: 720, fhd: 1080, '2k': 1440, '4k': 2160, full: 2160, low: 240, hemat: 144 };

const int = (value, fallback = null) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback;
};

/** Batas tinggi video dari env VIDEO_MAX_HEIGHT (default 1080), dibulatkan ke tinggi dikenal. */
export function videoMaxHeight(env = {}, fallback = 1080) {
  const requested = int(env.VIDEO_MAX_HEIGHT, fallback || 1080);
  const ceiling = Math.max(LOWEST_VIDEO_HEIGHT, Math.min(2160, requested));
  return ALL_VIDEO_HEIGHTS.filter(height => height <= ceiling).at(0) || LOWEST_VIDEO_HEIGHT;
}

/**
 * Token kualitas dari user -> tinggi terdekat yang benar-benar ada.
 * Penting buat case "260": YouTube tidak punya 260p, yang ada 240p. Kita snap + kasih tahu,
 * bukan diam-diam gagal.
 */
export function nearestHeight(value) {
  const requested = int(value);
  if (!requested) return null;
  if (ALL_VIDEO_HEIGHTS.includes(requested)) return requested;
  return ALL_VIDEO_HEIGHTS.reduce((best, height) => (
    Math.abs(height - requested) < Math.abs(best - requested) ? height : best
  ), ALL_VIDEO_HEIGHTS.at(-1));
}

/** Perkiraan ukuran (byte) untuk durasi & tinggi tertentu. */
export function estimateVideoBytes(durationSeconds, height, factor = 1.15) {
  const seconds = Number(durationSeconds);
  const mbps = VIDEO_BITRATE_MBPS[int(height)] ?? VIDEO_BITRATE_MBPS[720];
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.round((mbps / 8) * 1024 * 1024 * seconds * factor);
}

/**
 * Tinggi video (urun turun) yang perkiraan ukurannya masih muat di `fitBytes`.
 * [] berarti tidak ada yang muat (atau durasi tidak diketahui) -> pemanggil harus jujur.
 */
export function fittingHeights({ durationSeconds = null, fitBytes = null, maxHeight = 1080, factor = 1.15 } = {}) {
  const seconds = Number(durationSeconds);
  const fit = Number(fitBytes);
  const ceiling = int(maxHeight, 1080);
  if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(fit) || fit <= 0) return [];
  return ALL_VIDEO_HEIGHTS
    .filter(height => height <= ceiling)
    .filter(height => {
      const estimate = estimateVideoBytes(seconds, height, factor);
      return estimate !== null && estimate <= fit;
    })
    .sort((a, b) => b - a);
}

/** Selector "HD gabungan" (video-only + audio-only) untuk tinggi maksimum tertentu. */
export function hdMergedSelector(height) {
  const capped = int(height, 1080);
  return `bv*[ext=mp4][height<=${capped}]+ba[ext=m4a]/bv*[height<=${capped}]+ba/b[height<=${capped}]`;
}

/**
 * Tangga turun-kualitas: tinggi di bawah percobaan HD utama.
 * Tanpa informasi durasi, tangga lama [720,480,360,240] tetap dipakai (kompatibel dengan tes lama).
 */
export function downgradeHeights(topHeight = null) {
  const top = int(topHeight);
  if (!top) return [...DEFAULT_VIDEO_LADDER];
  const lower = ALL_VIDEO_HEIGHTS.filter(height => height < top);
  return lower.length ? lower : DEFAULT_VIDEO_LADDER.filter(height => height < top);
}

/**
 * Baca token kualitas dari argumen perintah, mis.
 * `/play 1080 <link>`, `/tt hd <link>`, `/play 4k <link>`.
 * Mengabaikan token yang muncul di dalam URL (hanya token berdiri sendiri yang dihitung).
 * @returns {{ source: string, requestedHeight: number|null, hint: string|null }}
 */
export function parseQualityHint(raw = '') {
  const text = String(raw || '').trim();
  if (!text) return { source: '', requestedHeight: null, hint: null, snappedFrom: null };
  let requestedHeight = null;
  let hint = null;
  let snappedFrom = null;
  const keep = [];
  for (const part of text.split(/\s+/)) {
    if (/^https?:\/\//i.test(part) || requestedHeight) { keep.push(part); continue; }
    const lower = part.toLowerCase();
    const preset = QUALITY_PRESETS[lower] ?? null;
    const bareMatch = /^(\d{2,4})p?$/i.test(lower) ? Number(lower.replace(/p$/i, '')) : null;
    const exact = ALL_VIDEO_HEIGHTS.includes(bareMatch) ? bareMatch : null;
    // Angka bebas (mis. 260, 300, 144) dipetakan ke tinggi yang benar-benar ada supaya user
    // dapat penjelasan, bukan "kualitas tidak dikenal" yang bikin error diam-diam.
    const loose = exact === null && bareMatch !== null && bareMatch >= LOWEST_VIDEO_HEIGHT && bareMatch <= 2160
      ? nearestHeight(bareMatch) : null;
    const value = preset ?? exact ?? loose;
    const snapped = loose !== null && preset === null && exact === null ? bareMatch : null;
    if (value) {
      requestedHeight = value;
      hint = lower;
      snappedFrom = snapped;
      continue;
    }
    keep.push(part);
  }
  return { source: keep.join(' '), requestedHeight, hint, snappedFrom };
}

/** Durasi manusiawi: 40 -> "0:40", 3725 -> "1:02:05". */
export function formatDuration(seconds) {
  const total = Math.round(Number(seconds));
  if (!Number.isFinite(total) || total <= 0) return '';
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export function formatMb(bytes) {
  return (Number(bytes || 0) / 1024 / 1024).toFixed(1);
}

/** "1080p" dari "1920x1080" atau "1080x1920" (Shorts vertikal) atau dari angka tinggi. */
export function qualityLabel({ resolution = null, height = null } = {}) {
  const dims = String(resolution || '').match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/i);
  const value = dims ? Math.min(Number(dims[1]), Number(dims[2])) : int(height);
  return value ? `${value}p` : '';
}

/**
 * Baris metadata yang dilihat user: judul, durasi, kualitas, ukuran.
 * Hanya bagian yang benar-benar diketahui ditampilkan (tanpa angka karangan).
 */
export function mediaInfoLine({ title = '', durationSeconds = null, resolution = null, height = null, sizeBytes = null, kind = 'mp4' } = {}) {
  const bits = [];
  const duration = formatDuration(durationSeconds);
  if (duration) bits.push(`⏱️ ${duration}`);
  const quality = qualityLabel({ resolution, height });
  if (quality) bits.push(`🎞️ ${quality}`);
  if (Number(sizeBytes) > 0) bits.push(`💾 ${formatMb(sizeBytes)} MB`);
  bits.push(kind === 'mp3' ? '🎵 MP3' : '🎬 MP4');
  const cleanTitle = String(title || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120);
  return cleanTitle ? `${cleanTitle}\n${bits.join(' · ')}` : bits.join(' · ');
}

/** Durasi maksimum (detik) yang masih mungkin dikirim sebagai MP4 pada tinggi tertentu. */
export function maxSecondsForHeight({ fitBytes = null, height = LOWEST_VIDEO_HEIGHT, factor = 1.15 } = {}) {
  const fit = Number(fitBytes);
  const mbps = VIDEO_BITRATE_MBPS[int(height, LOWEST_VIDEO_HEIGHT)] ?? VIDEO_BITRATE_MBPS[LOWEST_VIDEO_HEIGHT];
  if (!Number.isFinite(fit) || fit <= 0) return null;
  return Math.floor(fit / ((mbps / 8) * 1024 * 1024 * factor));
}

/** Kalimat jujur saat video jelas tidak akan muat dikirim (hemat bandwidth, user tidak digantung). */
export function oversizedVideoNotice({ durationSeconds = null, fitBytes = null, channel = 'telegram' } = {}) {
  const limit = maxSecondsForHeight({ fitBytes, height: LOWEST_VIDEO_HEIGHT });
  const seconds = Number(durationSeconds);
  if (!limit || !Number.isFinite(seconds) || seconds <= limit) return null;
  const minutes = Math.floor(limit / 60);
  return `Video ini durasi ${formatDuration(seconds)}, perkiraan MP4 termungil (${LOWEST_VIDEO_HEIGHT}p) sudah ±${formatMb(estimateVideoBytes(seconds, LOWEST_VIDEO_HEIGHT) || 0)} MB `
    + `> batas kirim ${channel === 'whatsapp' ? 'WhatsApp' : 'bot Telegram'} ${formatMb(fitBytes)} MB (mentok ±${minutes} menit di ${LOWEST_VIDEO_HEIGHT}p). MP4 dilewati (biar tidak nunggu lama), MP3 tetap jalan.`
    + `\nPilih salah satu: minta lewat WhatsApp (batas longgar), potong durasinya dulu, pakai /mp3 (lirik tetap jalan), atau ambil file dari folder outbox server.`;
}

export default { fittingHeights, hdMergedSelector, downgradeHeights, mediaInfoLine, formatDuration, qualityLabel, parseQualityHint, nearestHeight, videoMaxHeight, oversizedVideoNotice, maxSecondsForHeight };
