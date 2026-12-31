import { validSource } from './naze-api.js';
import { youtubeSearch } from './public-search.js';

// Pembuka sumber unduhan: pengguna boleh mengirim tautan ATAU judul lagu.
// Tanpa modul ini, ".play <judul>" selalu ditolak "Berikan URL ... yang valid"
// dan terlihat seperti fitur tidak bisa dipakai sama sekali.

const safe = value => String(value?.message || value || 'gagal')
  .replace(/https?:\/\//gi, '[tautan]')
  .replace(/[\r\n\t]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 180);

export function looksLikeUrl(text) {
  return /^https?:\/\/\S+$/i.test(String(text || '').trim());
}

/**
 * @param {string} input tautan atau kata kunci
 * @param {object} options
 * @param {Function} options.youtubeSearchImpl pencarian YouTube (bisa disuntik untuk tes)
 * @param {number} options.limit jumlah hasil pencarian
 * @returns {Promise<{ok:boolean,source?:string,kind:string,title?:string,channel?:string,error?:string}>}
 */
export async function resolveDownloadSource(input, { youtubeSearchImpl = youtubeSearch, limit = 5 } = {}) {
  const arg = String(input || '').trim();
  if (!arg) {
    return { ok: false, kind: 'empty', error: 'Kirim judul lagu atau tempel tautan YouTube/TikTok/X.' };
  }
  if (looksLikeUrl(arg)) {
    try {
      validSource(arg);
      return { ok: true, source: arg, kind: 'url' };
    } catch (error) {
      return { ok: false, kind: 'url', error: error?.message || 'Tautan sumber tidak didukung.' };
    }
  }
  let rows = [];
  try {
    rows = (await youtubeSearchImpl(arg, limit)) || [];
  } catch (error) {
    return { ok: false, kind: 'search', error: `Pencarian kata kunci gagal: ${safe(error)}. Coba tempel tautan video.` };
  }
  const best = rows.find(row => /^[\w-]{6,}$/.test(String(row?.id || '')));
  if (!best) {
    return {
      ok: false,
      kind: 'search',
      error: `Tidak ada hasil YouTube untuk "${arg.slice(0, 80)}". Pakai judul yang lebih spesifik (artis + judul) atau tempel tautan video.`,
    };
  }
  return {
    ok: true,
    kind: 'search',
    source: `https://www.youtube.com/watch?v=${best.id}`,
    title: String(best.title || '').slice(0, 140),
    channel: String(best.channel || best.uploader || '').slice(0, 80),
  };
}
