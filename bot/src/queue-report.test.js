import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { formatQueueStatus, queueStatusReport } from './queue-report.js';
import { channelLimits } from './resource-queue.js';

const base = {
  limits: { maxActiveJobs: 1, maxQueuedJobs: 6, minFreeDiskBytes: 180 * 1024 * 1024, maxDownloadMb: 180, maxAudioMb: 80, maxVideoMb: 180, sendLimitMb: 50, maxAudioMinutes: 1440 },
  freeDiskBytes: 1024 * 1024 * 1024,
};

test('antrean kosong dilaporkan apa adanya dengan batas aktif, bukan ditebak', async () => {
  const text = formatQueueStatus({ ...base, active: null, waiting: [] });
  assert.match(text, /Tidak ada job yang sedang berjalan \(antrean kosong\)/);
  assert.match(text, /Tidak ada job lain yang menunggu/);
  assert.match(text, /MP3 maks 80 MB \(1440 menit\), MP4 maks 180 MB, batas kirim 50 MB/);
  assert.match(text, /1024\.0 MB · minimal aman 180\.0 MB/);
});

test('label batas menyebut channel: Telegram 50 MB, WhatsApp 180 MB', () => {
  const tg = formatQueueStatus({ ...base, active: null, waiting: [], limits: channelLimits('telegram', {}) });
  assert.match(tg, /Batas aktif \(Telegram\)/);
  assert.match(tg, /MP4 maks 50 MB, batas kirim 50 MB/);
  const wa = formatQueueStatus({ ...base, active: null, waiting: [], limits: channelLimits('whatsapp', {}) });
  assert.match(wa, /Batas aktif \(WhatsApp\)/);
  assert.match(wa, /MP4 maks 180 MB, batas kirim 180 MB/);
});

test('job aktif dan antrean ditampilkan dengan posisi, ukuran, dan prioritas owner tanpa data rahasia', () => {
  const now = Date.now();
  const text = formatQueueStatus({
    ...base,
    active: { label: 'play', pid: 4242, since: now - 5 * 60000 },
    waiting: [
      { position: 1, label: 'owner · tt', owner: true, sizeBytes: 8 * 1024 * 1024, waitedMs: 30000 },
      { position: 2, label: 'mp3', owner: false, sizeBytes: null, waitedMs: 90000 },
    ],
  });
  assert.match(text, /Sedang dikerjakan: play \(5 menit berjalan\)/);
  assert.match(text, /Mengantre \(2\)/);
  assert.match(text, /1\. owner · tt · ±8\.0 MB · menunggu 1 menit · owner/);
  assert.match(text, /2\. mp3 · ukuran belum diketahui · menunggu 2 menit/);
  assert.doesNotMatch(text, /4242/, 'pid tidak boleh ikut dikirim');
  assert.doesNotMatch(text, /@(s\.whatsapp\.net|telegram)/);
});

test('queueStatusReport membaca status nyata dari folder antrean sementara', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-queue-report-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const text = await queueStatusReport({ env: { SMOKE_TEST_MODE: '1', RESOURCE_QUEUE_DIR: dir } });
  assert.match(text, /STATUS|Antrean|antrean/i);
  assert.match(text, /Urutan: owner didahulukan/);
});
