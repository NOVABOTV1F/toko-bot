const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const USER_AGENT = 'TokoDigitalLina/1.0 (https://github.com/NOVABOTV1F/toko-bot)';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const CACHE_MS = 10 * 60 * 1000;
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const IMAGE_HOSTS = new Set(['upload.wikimedia.org', 'thumb.wikimedia.org']);
const candidateCache = new WeakMap();
const pendingCandidateSearches = new WeakMap();

function textOnly(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ').trim().slice(0, 160);
}

function licenseAllowed(name) {
  return /^(?:CC0\b|Public domain\b)/i.test(name)
    || /^CC BY\s+\d/i.test(name);
}

function safeUrl(value, hosts) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && hosts.has(url.hostname) ? url : null;
  } catch { return null; }
}

async function readImage(response) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_IMAGE_BYTES) throw new Error('Gambar anime melewati batas ukuran.');
  const type = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
  if (!IMAGE_MIMES.has(type)) throw new Error('Format gambar anime tidak didukung.');

  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_IMAGE_BYTES) {
          await reader.cancel();
          throw new Error('Gambar anime melewati batas ukuran.');
        }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock?.(); }
    if (!size) throw new Error('Gambar anime kosong.');
    return { buffer: Buffer.concat(chunks, size), mime: type };
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) throw new Error('Gambar anime kosong atau melewati batas ukuran.');
  return { buffer, mime: type };
}

async function searchAnimeCandidates(fetcher) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', generator: 'search', gsrnamespace: '6',
    gsrsearch: 'anime girl illustration', gsrlimit: '20', prop: 'imageinfo',
    iiprop: 'url|mime|size|extmetadata', iiurlwidth: '640',
    iiextmetadatalanguage: 'en',
    iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|ObjectName',
  });
  const apiResponse = await fetcher(`${COMMONS_API}?${params}`, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!apiResponse.ok) throw new Error(`Wikimedia Commons HTTP ${apiResponse.status}.`);
  const data = await apiResponse.json();
  const pages = Object.values(data?.query?.pages || {});
  const candidates = [];

  for (const page of pages) {
    const info = page?.imageinfo?.[0];
    const metadata = info?.extmetadata || {};
    const licenseName = textOnly(metadata.LicenseShortName?.value);
    const licenseUrl = textOnly(metadata.LicenseUrl?.value);
    const artist = textOnly(metadata.Artist?.value);
    const imageUrl = safeUrl(info?.thumburl || info?.url, IMAGE_HOSTS);
    const sourceUrl = safeUrl(info?.descriptionurl, new Set(['commons.wikimedia.org']));
    const title = textOnly(String(page?.title || '').replace(/^File:/i, '').replace(/_/g, ' '));
    if (!info || !IMAGE_MIMES.has(String(info.mime || '').toLowerCase()) || !licenseAllowed(licenseName)) continue;
    if (!imageUrl || !sourceUrl || !title) continue;
    if (/^CC BY\s+\d/i.test(licenseName) && !artist) continue;
    candidates.push({ imageUrl, sourceUrl, title, artist, licenseName, licenseUrl });
  }

  if (!candidates.length) throw new Error('Tidak ada gambar anime berlisensi terbuka yang sesuai.');
  return candidates;
}

async function getAnimeCandidates(fetcher, rng, now) {
  const current = candidateCache.get(fetcher);
  if (current && current.expiresAt > now()) return current;
  const pending = pendingCandidateSearches.get(fetcher);
  if (pending) return pending;

  const request = searchAnimeCandidates(fetcher).then(candidates => {
    const initialIndex = Math.min(candidates.length - 1, Math.max(0, Math.floor(Number(rng()) * candidates.length)));
    const entry = { candidates, nextIndex: initialIndex, expiresAt: now() + CACHE_MS };
    candidateCache.set(fetcher, entry);
    return entry;
  });
  pendingCandidateSearches.set(fetcher, request);
  try { return await request; }
  finally { if (pendingCandidateSearches.get(fetcher) === request) pendingCandidateSearches.delete(fetcher); }
}

async function downloadAnimeImage(chosen, fetcher) {
  const mediaResponse = await fetcher(chosen.imageUrl, {
    headers: { 'user-agent': USER_AGENT, accept: 'image/jpeg,image/png,image/webp' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!mediaResponse.ok) throw new Error(`Unduhan gambar anime HTTP ${mediaResponse.status}.`);
  const image = await readImage(mediaResponse);
  const name = chosen.artist || chosen.title;
  const credit = `Gambar: ${name} · ${chosen.licenseName} · Wikimedia Commons: ${chosen.sourceUrl.href}`;
  return {
    ...image,
    title: chosen.title,
    artist: chosen.artist,
    licenseName: chosen.licenseName,
    licenseUrl: safeUrl(chosen.licenseUrl, new Set(['creativecommons.org']))?.href || '',
    sourceUrl: chosen.sourceUrl.href,
    credit: credit.slice(0, 420),
  };
}

/** Downloads an attributed, openly licensed anime illustration and rotates through search results. */
export async function fetchAnimeImage({ fetcher = globalThis.fetch, rng = Math.random, now = Date.now } = {}) {
  const pool = await getAnimeCandidates(fetcher, rng, now);
  const chosen = pool.candidates[pool.nextIndex];
  pool.nextIndex = (pool.nextIndex + 1) % pool.candidates.length;
  return downloadAnimeImage(chosen, fetcher);
}
