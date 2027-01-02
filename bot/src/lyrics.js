// Lirik untuk file unduhan: pakai LRCLIB (basis data lirik terbuka, https://lrclib.net).
// Aturan main:
// - Sumber resmi cuma API publik LRCLIB (bukan scraping situs lirik berhak-cipta).
// - Yang dicari: lagu yang metadata judul/artisnya sudah diketahui dari sumber (YouTube/TikTok oEmbed).
// - Kalau hanya lirik polos yang ada, kita buat timestamp ESTIMASI (bagi rata sesuai durasi) dan
//   itu DIBERI LABEL JELAS, bukan disamaratakan sebagai timestamp resmi.
// - Pemakaian untuk konten milik sendiri / yang berhak; bukan alat scraping massal.

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_ROWS = 24;

const int = (value, fallback = null) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback;
};

/** Buang noise judul YouTube/TikTok: "(Official Video)", "Lyrics", "#shorts", dsb. */
export function cleanSongTitle(value = '') {
  return String(value || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*(official|video|audio|lyric|lyrics|visualizer|mv|cover|version|subtitle)[^)]*\)/ig, ' ')
    .replace(/#[\p{L}\p{N}_]*/gu, ' ')
    .replace(/\b(official video|official audio|official lyric video|lyrics?|lyric video|visualizer|mv|hd|4k|shorts)\b/ig, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * "Artist - Title" atau "Title" -> { title, artist }.
 * Dipakai saat user menulis `/lirik Judul - Artis` alih-alih menempel tautan.
 */
export function splitTitleArtist(text = '') {
  const raw = String(text || '').trim();
  if (!raw) return { title: '', artist: '' };
  const parts = raw.split(/\s+[-–—|]\s+/).map(part => part.trim()).filter(Boolean);
  if (parts.length >= 2) return { title: cleanSongTitle(parts.slice(1).join(' - ')), artist: cleanSongTitle(parts[0]) };
  return { title: cleanSongTitle(raw), artist: '' };
}

/** "3:25" / "1:02:05" / "215" / "durasi 3m25s" -> detik (atau null). */
export function parseDurationSeconds(value = '') {
  const text = String(value || '').trim().toLowerCase();
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text) > 0 ? Number(text) : null;
  const hms = text.match(/^(\d+):([0-5]?\d):([0-5]?\d)$/);
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  const ms = text.match(/^(\d+):([0-5]?\d)(?:[.,]\d+)?$/);
  if (ms) return Number(ms[1]) * 60 + Number(ms[2]);
  const unit = text.match(/^(?:(\d+)\s*(?:m|menit|min)\s*)?(?:(\d+)\s*(?:s|detik|sec))?$/);
  if (unit && (unit[1] || unit[2])) return Number(unit[1] || 0) * 60 + Number(unit[2] || 0);
  return null;
}

/**
 * Teks yang ditempel user -> struktur. Baris khusus di awal boleh dipakai untuk metadata:
 *   judul: ... | artis: ... | durasi: 3:25
 * Sisanya dianggap baris lirik.
 */
export function parseManualLyrics(text = '') {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const meta = { title: '', artist: '', durationSeconds: null };
  const body = [];
  let seenContent = false;
  for (const line of lines) {
    const trimmed = line.trim();
    const key = trimmed.match(/^(judul|title|artis|artist|penyanyi|durasi|duration|album)\s*[:=]\s*(.+)$/i);
    if (key && !seenContent) {
      const name = key[1].toLowerCase();
      const value = key[2].trim();
      if (/^(judul|title)$/.test(name)) meta.title = value;
      else if (/^(artis|artist|penyanyi)$/.test(name)) meta.artist = value;
      else if (/^(durasi|duration)$/.test(name)) meta.durationSeconds = parseDurationSeconds(value);
      else if (name === 'album') meta.album = value;
      continue;
    }
    if (trimmed) seenContent = true;
    body.push(line);
  }
  return { ...meta, lines: body.map(line => line.trimEnd()).filter((line, index, all) => line.trim() !== '' || (index > 0 && all[index - 1].trim() !== '')) };
}

/** Baris lirik yang sudah ada timestamp-nya tidak dihitung ulang. */
const TIMESTAMP_LINE = /^\s*\[\d{1,2}:\d{2}(?:[.,]\d{1,3})?\]/;

export function hasTimestamps(text = '') {
  return String(text || '').split('\n').filter(line => line.trim()).some(line => TIMESTAMP_LINE.test(line));
}

/** Detik -> "[mm:ss.cc]". */
export function lrcStamp(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const mm = Math.floor(total / 60);
  const ss = Math.floor(total % 60);
  const cc = Math.round((total - Math.floor(total)) * 100);
  return `[${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(Math.min(99, cc)).padStart(2, '0')}]`;
}

/**
 * Lirik polos + durasi -> LRC dengan timestamp ESTIMASI (bagi rata di jendela lagu).
 * Jujur: ini perkiraan, bukan karaoke resmi, dan labelnya ada di header file.
 */
export function estimateSyncedLrc(text = '', { durationSeconds = null, leadSeconds = 2, tailSeconds = 4 } = {}) {
  const duration = int(durationSeconds);
  const lines = String(text || '').replace(/\r/g, '').split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#') && !TIMESTAMP_LINE.test(line));
  if (!lines.length) return '';
  if (!duration) {
    // Tanpa durasi, tetap buat LRC tapi dengan stamp递增 kasar 3 detik/baris + keterangan.
    return lines.map((line, index) => `${lrcStamp(index * 3)}${line}`).join('\n');
  }
  const usable = Math.max(8, duration - leadSeconds - tailSeconds);
  const step = usable / lines.length;
  return lines.map((line, index) => `${lrcStamp(leadSeconds + index * step)}${line}`).join('\n');
}

/** Header LRC supaya aplikasi karaoke/baca-meta mengenalinya. */
export function buildLrcDoc({ title = '', artist = '', album = '', body = '', estimated = false, origin = 'LRCLIB' } = {}) {
  const head = [];
  if (title) head.push(`# Title: ${title}`);
  if (artist) head.push(`# Artist: ${artist}`);
  if (album) head.push(`# Album: ${album}`);
  head.push(`# Source: ${origin || 'LRCLIB'}`);
  if (estimated) head.push('# Note: ESTIMASI - timestamp bagi rata dari durasi, bukan timestamp resmi');
  head.push('');
  return `${head.join('\n')}\n${String(body || '').trim()}\n`;
}

/** Nama file .lrc yang aman (tanpa karakter ganjil). */
export function lrcFilename(title = 'lirik') {
  const safe = String(title || '').normalize('NFKD')
    .replace(/[^\p{L}\p{N}_ -]/gu, '')
    .trim().replace(/\s+/g, '-').slice(0, 60);
  return `${safe || 'lirik'}.lrc`;
}

function lrclibScore(row, { title = '', artist = '', durationSeconds = null } = {}) {
  const wantTitle = cleanSongTitle(title).toLowerCase();
  const wantArtist = String(artist || '').toLowerCase().trim();
  const gotTitle = cleanSongTitle(row?.trackName || '').toLowerCase();
  const gotArtist = String(row?.artistName || '').toLowerCase();
  let score = 0;
  if (wantTitle && gotTitle === wantTitle) score += 5;
  else if (wantTitle && gotTitle && (gotTitle.includes(wantTitle) || wantTitle.includes(gotTitle))) score += 3;
  if (wantArtist && gotArtist && (gotArtist.includes(wantArtist) || wantArtist.includes(gotArtist))) score += 3;
  if (row?.syncedLyrics && TIMESTAMP_LINE.test(row.syncedLyrics)) score += 4;
  if (row?.plainLyrics) score += 1;
  const gotDuration = int(row?.duration);
  const wantDuration = int(durationSeconds);
  if (gotDuration && wantDuration) score += Math.abs(gotDuration - wantDuration) <= 12 ? 3 : (Math.abs(gotDuration - wantDuration) <= 45 ? 1 : -2);
  return score;
}

async function lrclibJson(url, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const response = await fetchImpl(url, {
    headers: { 'user-agent': 'TokoBot-Lina/1.0 (private use, open lyrics API)' },
    signal: AbortSignal.timeout(Math.min(30_000, Math.max(2_000, int(timeoutMs, DEFAULT_TIMEOUT_MS)))),
    redirect: 'error',
  });
  if (!response?.ok) throw Object.assign(new Error(`Layanan lirik: HTTP ${response?.status || '?'}`), { failureKind: 'status' });
  const raw = await response.text();
  if (raw.length > 2 * 1024 * 1024) throw Object.assign(new Error('Layanan lirik: balasan terlalu besar'), { failureKind: 'tool' });
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error('Layanan lirik: balasan bukan JSON'), { failureKind: 'tool' }); }
}

/**
 * Cari lirik (synced > plain) di LRCLIB.
 * @returns {{ rows: Array, error?: string }}
 */
export async function searchLrclib({ title = '', artist = '', durationSeconds = null, fetchImpl = fetch, env = process.env, limit = MAX_ROWS } = {}) {
  const track = cleanSongTitle(title);
  if (!track) return { rows: [], error: 'judul lagu tidak diketahui' };
  const base = String(env.LRCLIB_BASE_URL || 'https://lrclib.net').replace(/\/+$/, '');
  const timeoutMs = int(env.LRCLIB_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const attempt = async (path, params) => {
    const url = new URL(`${base}${path}`);
    for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, String(value));
    const data = await lrclibJson(url, { fetchImpl, timeoutMs });
    return Array.isArray(data) ? data.filter(Boolean) : (data ? [data] : []);
  };
  const collected = [];
  try {
    // /api/get = pencocokan paling ketat (judul + artis + durasi), /api/search = lebih longgar.
    if (artist && durationSeconds) {
      try { collected.push(...await attempt('/api/get', { track_name: track.slice(0, 180), artist_name: artist.slice(0, 120), duration: durationSeconds })); } catch { /* lanjut ke search */ }
    }
    collected.push(...await attempt('/api/search', {
      track_name: track.slice(0, 180),
      ...(artist ? { artist_name: artist.slice(0, 120) } : {}),
      ...(durationSeconds ? { duration: durationSeconds } : {}),
    }));
  } catch (error) {
    return { rows: [], error: error?.message ? String(error.message).slice(0, 160) : 'layanan lirik tidak dapat dihubungi' };
  }
  const unique = [];
  const seen = new Set();
  for (const row of collected) {
    const key = `${row?.id || ''}|${cleanSongTitle(row?.trackName || '')}|${String(row?.artistName || '')}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }
  unique.sort((a, b) => lrclibScore(b, { title: track, artist, durationSeconds }) - lrclibScore(a, { title: track, artist, durationSeconds }));
  return { rows: unique.slice(0, Math.max(1, Math.min(50, int(limit, MAX_ROWS)))) };
}

/**
 * Satu pintu untuk semua jalur lirik (dipakai download-flow & command /lirik).
 * @returns {{ lrc: string|null, kind: 'synced'|'estimated'|null, title, artist, reason?: string, estimated?: boolean, origin?: string }}
 */
export async function resolveLyrics({ title = '', artist = '', durationSeconds = null, plainText = '', fetchImpl = fetch, env = process.env, allowEstimated = true } = {}) {
  const wantTitle = cleanSongTitle(title);
  if (plainText.trim()) {
    const manual = parseManualLyrics(plainText);
    const bodyLines = manual.lines.filter(line => line.trim());
    const effectiveTitle = wantTitle || manual.title;
    const effectiveArtist = String(artist || manual.artist || '').trim();
    const effectiveDuration = int(durationSeconds) || int(manual.durationSeconds) || null;
    if (!bodyLines.length) return { lrc: null, kind: null, title: effectiveTitle, artist: effectiveArtist, reason: 'teks lirik yang ditempel kosong' };
    if (hasTimestamps(manual.lines.join('\n'))) {
      return {
        lrc: buildLrcDoc({ title: effectiveTitle, artist: effectiveArtist, album: manual.album, body: manual.lines.join('\n').trim(), estimated: false, origin: 'lirik yang ditempel (timestamp sudah ada)' }),
        kind: 'synced', title: effectiveTitle, artist: effectiveArtist, origin: 'manual',
      };
    }
    if (!allowEstimated) return { lrc: null, kind: null, title: effectiveTitle, artist: effectiveArtist, reason: 'lirik polos butuh durasi untuk dibuatkan timestamp estimasi' };
    const body = estimateSyncedLrc(manual.lines.join('\n'), { durationSeconds: effectiveDuration });
    return {
      lrc: buildLrcDoc({ title: effectiveTitle, artist: effectiveArtist, album: manual.album, body, estimated: true, origin: 'lirik yang ditempel (sinkronisasi estimasi)' }),
      kind: 'estimated', estimated: true, title: effectiveTitle, artist: effectiveArtist,
      durationSeconds: effectiveDuration, origin: 'manual',
      note: effectiveDuration ? 'Timestamp ESTIMASI: dibagi rata sepanjang durasi lagu.' : 'Timestamp ESTIMASI: durasi tidak diketahui, dianggap 3 detik per baris.',
    };
  }

  if (!wantTitle) return { lrc: null, kind: null, title: '', artist: '', reason: 'judul lagu tidak diketahui dari sumber (biasanya Shorts/klip bicara, bukan lagu)' };

  const found = await searchLrclib({ title: wantTitle, artist, durationSeconds, fetchImpl, env });
  if (found.error && !found.rows.length) {
    return { lrc: null, kind: null, title: wantTitle, artist, reason: found.error };
  }
  const synced = found.rows.find(row => typeof row?.syncedLyrics === 'string' && /\[\d{1,2}:\d{2}(?:[.,]\d{1,3})?\]/.test(row.syncedLyrics));
  if (synced) {
    return {
      lrc: buildLrcDoc({ title: synced.trackName || wantTitle, artist: synced.artistName || artist, album: synced.albumName, body: synced.syncedLyrics.slice(0, 100_000), estimated: false, origin: 'LRCLIB' }),
      kind: 'synced', title: synced.trackName || wantTitle, artist: synced.artistName || artist, origin: 'lrclib',
    };
  }
  const plain = found.rows.find(row => typeof row?.plainLyrics === 'string' && row.plainLyrics.trim());
  if (plain && allowEstimated) {
    const duration = int(plain.duration) || int(durationSeconds) || null;
    const body = estimateSyncedLrc(plain.plainLyrics, { durationSeconds: duration });
    return {
      lrc: buildLrcDoc({ title: plain.trackName || wantTitle, artist: plain.artistName || artist, album: plain.albumName, body, estimated: true, origin: 'LRCLIB (lirik polos, sinkronisasi estimasi)' }),
      kind: 'estimated', estimated: true, title: plain.trackName || wantTitle, artist: plain.artistName || artist,
      durationSeconds: duration, origin: 'lrclib',
      note: 'Lirik resmi belum punya timestamp: dibuatkan timestamp ESTIMASI dari durasi.',
    };
  }
  if (plain) return { lrc: null, kind: null, title: plain.trackName || wantTitle, artist: plain.artistName || artist, reason: 'lirik polos ditemukan tetapi tidak bisa disinkronkan (durasi tidak diketahui)' };
  return {
    lrc: null, kind: null, title: wantTitle, artist,
    reason: found.rows.length
      ? 'lirik tidak ketemu di LRCLIB (judul kurang cocok)'
      : 'lirik tidak ketemu di LRCLIB',
    hint: 'Kirim /lirik judul - artis, atau tempel lirikmu: /lirik lalu teks (baris "durasi: 3:25" boleh).',
  };
}

export default { resolveLyrics, searchLrclib, estimateSyncedLrc, buildLrcDoc, parseManualLyrics, splitTitleArtist, parseDurationSeconds, lrcFilename, cleanSongTitle, hasTimestamps };
