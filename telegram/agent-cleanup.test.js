import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { handleTelegramUpdate } from './agent.js';

const HOUR = 3600 * 1000;
const update = text => ({ message: { text, chat: { id: 11, type: 'private' }, from: { id: 11 }, message_id: 9 } });

async function stage() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-cleanup-cmd-'));
  const stateDir = path.join(base, 'state');
  await fs.mkdir(stateDir, { recursive: true });
  const downloads = path.join(base, 'data/downloads');
  const media = path.join(base, 'data/media');
  const now = Date.now();
  const put = async (rel, size, ageMs) => {
    const full = path.join(base, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, Buffer.alloc(size, 3));
    const stamp = new Date(now - ageMs);
    await fs.utimes(full, stamp, stamp);
  };
  await put('data/downloads/yt-gagal-403/job.mp4', 12 * 1024 * 1024, 8 * HOUR);
  await put('data/downloads/yt-gagal-403/sisa.mp4.part', 6 * 1024 * 1024, 8 * HOUR);
  await put('data/downloads/outbox/lama.mp3', 4 * 1024 * 1024, 30 * HOUR);
  await put('data/downloads/yt-hidup/baru.mp4', 2 * 1024 * 1024, 2 * 60 * 1000);
  await put('data/media/foto-lama.jpg', 1024 * 1024, 40 * HOUR);
  // Barang yang haram disentuh.
  await put('data/telegram-store.json', 2048, 200 * HOUR);
  await put('data/telegram-store-settings.json', 1024, 200 * HOUR);
  await put('data/titipan/barang.txt', 1024, 200 * HOUR);
  await put('data/approvals.json', 512, 200 * HOUR);
  await put('data/linadigital.env', 256, 200 * HOUR);
  await put('data/cookies.txt', 128, 200 * HOUR);
  await put('data/wa-auth/session.db', 4096, 200 * HOUR);
  const env = {
    OWNER_CHAT_ID: '11',
    DOWNLOAD_ROOT_DIR: downloads,
    MEDIA_CACHE_DIR: media,
    MEDIA_RETENTION_HOURS: '24',
  };
  const prior = process.env.TELEGRAM_STATE_PATH;
  process.env.TELEGRAM_STATE_PATH = path.join(stateDir, 'telegram-store.json');
  const exists = rel => fs.stat(path.join(base, rel)).then(() => true, () => false);
  return { base, env, now, put, exists,
    async end() {
      if (prior === undefined) delete process.env.TELEGRAM_STATE_PATH; else process.env.TELEGRAM_STATE_PATH = prior;
      await fs.rm(base, { recursive: true, force: true });
    } };
}

test('/bersihin menghitung dulu (dry-run) tanpa menghapus', async () => {
  const s = await stage();
  try {
    const sent = [];
    const out = await handleTelegramUpdate(update('/bersihin'), { env: s.env, sendMessage: (...a) => sent.push(a[1]) });
    const text = out.answer || sent.map(x => x).join('\n');
    assert.match(text, /RENCANA BERSIH-BERSIH/);
    assert.match(text, /yt-gagal-403/);
    assert.match(text, /belum ada yang dihapus/i);
    assert.match(text, /\/bersihin ya/);
    assert.equal(await s.exists('data/downloads/yt-gagal-403/job.mp4'), true, 'dry-run tidak boleh menghapus');
    assert.equal(await s.exists('data/downloads/outbox/lama.mp3'), true);
  } finally { await s.end(); }
});

test('/bersihin ya menghapus yatim + kadaluarsa, melapor MB, dan data/ tetap utuh', async () => {
  const s = await stage();
  try {
    const out = await handleTelegramUpdate(update('/bersihin ya'), { env: s.env, sendMessage: () => {} });
    const text = out.answer;
    assert.match(text, /DIEKSEKUSI/);
    assert.match(text, /Sebelum .* Sesudah|dihapus/i);
    assert.equal(await s.exists('data/downloads/yt-gagal-403/job.mp4'), false);
    assert.equal(await s.exists('data/downloads/yt-gagal-403/sisa.mp4.part'), false);
    assert.equal(await s.exists('data/downloads/outbox/lama.mp3'), false);
    assert.equal(await s.exists('data/media/foto-lama.jpg'), false);
    assert.equal(await s.exists('data/downloads/yt-hidup/baru.mp4'), true, 'file muda jangan ikut tersapu');
    for (const rel of ['data/telegram-store.json', 'data/telegram-store-settings.json', 'data/titipan/barang.txt',
      'data/approvals.json', 'data/linadigital.env', 'data/cookies.txt', 'data/wa-auth/session.db']) {
      assert.equal(await s.exists(rel), true, `haram disentuh tapi hilang: ${rel}`);
    }
  } finally { await s.end(); }
});

test('/cekdisk melaporkan ruang + folder terpantau + policy retensi', async () => {
  const s = await stage();
  try {
    const out = await handleTelegramUpdate(update('/cekdisk'), { env: s.env, sendMessage: () => {} });
    assert.match(out.answer, /DISK|ruang bebas/i);
    assert.match(out.answer, /data\/downloads|folder unduhan/i);
    assert.match(out.answer, /24 jam/);
    assert.match(out.answer, /\/bersihin/);
    assert.equal(await s.exists('data/downloads/outbox/lama.mp3'), true, 'cekdisk tidak boleh menghapus');
  } finally { await s.end(); }
});

test('/cekdownloader menampilkan pemakaian ruang + kebijakan sapuan', async () => {
  const s = await stage();
  try {
    const out = await handleTelegramUpdate(update('/cekdownloader'), { env: s.env, sendMessage: () => {} });
    assert.match(out.answer, /DISK|ruang bebas/i);
    assert.match(out.answer, /hapus setelah kirim/i);
    assert.match(out.answer, /\/bersihin/);
  } finally { await s.end(); }
});
