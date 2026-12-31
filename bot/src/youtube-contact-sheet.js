import sharp from 'sharp';

const TILE_WIDTH = 160;
const TILE_HEIGHT = 90;
const COLUMNS = 4;
const MAX_ROWS = 19;
const MAX_THUMBNAIL_BYTES = 512 * 1024;

function isPublicThumbnail(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && url.hostname === 'i.ytimg.com' && /^\/vi\/[A-Za-z0-9_-]{1,20}\/(?:hqdefault|mqdefault|sddefault)\.jpg$/.test(url.pathname);
  } catch { return false; }
}
async function readThumbnail(url, fetchImpl) {
  if (!isPublicThumbnail(url)) return null;
  try {
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(7000) });
    if (!response.ok || !(response.headers.get('content-type') || '').toLowerCase().startsWith('image/')) return null;
    const size = Number(response.headers.get('content-length') || 0);
    if (size > MAX_THUMBNAIL_BYTES) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length && bytes.length <= MAX_THUMBNAIL_BYTES ? bytes : null;
  } catch { return null; }
}
async function mapLimited(items, concurrency, fn) {
  const output = Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) { const index = next++; output[index] = await fn(items[index], index); }
  }));
  return output;
}

export async function createYouTubeContactSheet(rows, { fetchImpl = fetch, sharpImpl = sharp } = {}) {
  const items = Array.isArray(rows) ? rows.slice(0, MAX_ROWS) : [];
  if (!items.length) throw new Error('Belum ada hasil untuk dibuat pratinjau.');
  const images = await mapLimited(items, 4, row => readThumbnail(row?.thumbnail, fetchImpl));
  if (!images.some(Boolean)) throw new Error('Thumbnail YouTube belum bisa diakses. Tautan hasil tetap dapat dikirim.');
  const tileBuffers = await Promise.all(images.map(async (image, index) => {
    const background = image
      ? await sharpImpl(image).rotate().resize(TILE_WIDTH, TILE_HEIGHT, { fit: 'cover', position: 'centre' }).jpeg({ quality: 66, mozjpeg: true }).toBuffer()
      : await sharpImpl({ create: { width: TILE_WIDTH, height: TILE_HEIGHT, channels: 3, background: '#263238' } }).jpeg({ quality: 66 }).toBuffer();
    const badge = Buffer.from(`<svg width="36" height="26"><rect x="0" y="0" width="36" height="26" rx="6" fill="#101820" fill-opacity="0.88"/><text x="18" y="19" font-family="Arial,sans-serif" font-size="15" font-weight="700" text-anchor="middle" fill="white">${index + 1}</text></svg>`);
    return sharpImpl(background).composite([{ input: badge, left: 5, top: 5 }]).jpeg({ quality: 66, mozjpeg: true }).toBuffer();
  }));
  const rowsCount = Math.ceil(tileBuffers.length / COLUMNS);
  const composite = tileBuffers.map((input, index) => ({ input, left: (index % COLUMNS) * TILE_WIDTH, top: Math.floor(index / COLUMNS) * TILE_HEIGHT }));
  return sharpImpl({ create: { width: COLUMNS * TILE_WIDTH, height: rowsCount * TILE_HEIGHT, channels: 3, background: '#17202a' } })
    .composite(composite).jpeg({ quality: 72, mozjpeg: true }).toBuffer();
}
