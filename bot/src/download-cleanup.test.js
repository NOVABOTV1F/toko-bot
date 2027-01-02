import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { cleanupPolicy, cleanupRoots, deleteAfterSend, isProtectedPath, planDownloadCleanup, formatCleanupPlan, sweepAfterJob } from './download-cleanup.js';

const HOUR = 3600 * 1000;
async function fixture() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dl-cleanup-'));
  const now = Date.now();
  const put = async (rel, size, ageMs) => {
    const full = path.join(base, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, Buffer.alloc(size, 7));
    const stamp = new Date(now - ageMs);
    await fs.utimes(full, stamp, stamp);
    return full;
  };
  const env = { DOWNLOAD_ROOT_DIR: path.join(base, 'data/downloads'), MEDIA_CACHE_DIR: path.join(base, 'data/media') };
  return { base, env, now, put,
    exists: rel => fs.stat(path.join(base, rel)).then(() => true, () => false),
    size: rel => fs.stat(path.join(base, rel)).then(s => s.size) };
}

test('plan saja (dry-run) tidak menghapus apa pun, yatim & kadaluarsa terlihat', async () => {
  const f = await fixture();
  try {
    await f.put('data/downloads/yt-lama/job.mp4', 2 * 1024 * 1024, 3 * HOUR);
    await f.put('data/downloads/outbox/besar.mp3', 1024 * 1024, 40 * HOUR);
    await f.put('data/downloads/sisa.mp4.part', 512 * 1024, 2 * HOUR);
    await f.put('data/downloads/yt-baru/hidup.mp4', 1024 * 1024, 60 * 1000);
    await f.put('data/media/lama.jpg', 256 * 1024, 30 * HOUR);
    await f.put('data/media/baru.jpg', 256 * 1024, 10 * 60 * 1000);
    const plan = await planDownloadCleanup({ env: f.env, rootDir: f.base, now: f.now, apply: false });
    const reasons = Object.fromEntries(plan.planned.map(row => [row.name, row.reason]));
    assert.equal(reasons['job.mp4'], 'folder-kerja-yatim');
    assert.equal(reasons['besar.mp3'], 'kadaluarsa');
    assert.equal(reasons['sisa.mp4.part'], 'sisa-parsial');
    assert.equal(reasons['lama.jpg'], 'kadaluarsa');
    assert.ok(!('hidup.mp4' in reasons) && !('baru.jpg' in reasons), 'file muda tidak boleh ikut terhapus');
    assert.ok(plan.plannedBytes > 3 * 1024 * 1024);
    assert.equal(await f.exists('data/downloads/yt-lama/job.mp4'), true, 'dry-run tidak boleh menghapus');
    const text = formatCleanupPlan(plan);
    assert.match(text, /RENCANA BERSIH-BERSIH/);
    assert.match(text, /\/bersihin ya/);
    assert.match(text, /tidak pernah disentuh/);
  } finally { await fs.rm(f.base, { recursive: true, force: true }); }
});

test('eksekusi hanya menyapu folder whitelist; data/ (store, titipan, env, cookies) tetap utuh', async () => {
  const f = await fixture();
  try {
    await f.put('data/downloads/yt-lama/job.mp4', 2 * 1024 * 1024, 5 * HOUR);
    await f.put('data/downloads/yt-lama/sisa.ytdl', 64 * 1024, 5 * HOUR);
    await f.put('data/media/lama.jpg', 512 * 1024, 50 * HOUR);
    const guards = {
      'data/telegram-store.json': 4096, 'data/telegram-store-settings.json': 2048,
      'data/titipan/catatan.txt': 3072, 'data/titipan.json': 1024, 'data/approvals.json': 1024,
      'data/linadigital.env': 512, 'data/cookies.txt': 300, 'data/wa-auth/session.db': 4096,
      'data/downloads/outbox/cookies.txt': 256,
    };
    for (const [rel, size] of Object.entries(guards)) await f.put(rel, size, 90 * HOUR);
    const result = await planDownloadCleanup({ env: f.env, rootDir: f.base, now: f.now, apply: true });
    assert.equal(result.deletedFiles, 3, `terhapus: ${result.planned.map(r => r.name).join(', ')}`);
    assert.equal(await f.exists('data/downloads/yt-lama/job.mp4'), false);
    assert.equal(await f.exists('data/media/lama.jpg'), false);
    for (const rel of Object.keys(guards)) assert.equal(await f.exists(rel), true, `dilindungi tapi hilang: ${rel}`);
    assert.equal(await f.exists('data/downloads/yt-lama'), false, 'folder kerja kosong harus ikut hilang');
    assert.ok(result.freedNote.includes('Sebelum') && result.freedNote.includes('Sesudah'));
  } finally { await fs.rm(f.base, { recursive: true, force: true }); }
});

test('desak disk: file tertua disapu lebih dulu, file yang baru dibuat tidak diganggu', async () => {
  const f = await fixture();
  try {
    await f.put('data/downloads/a-tertua.mp4', 3 * 1024 * 1024, 6 * HOUR);
    await f.put('data/downloads/b-tengah.mp4', 3 * 1024 * 1024, 3 * HOUR);
    await f.put('data/downloads/c-lagi-dipakai.mp4', 3 * 1024 * 1024, 30 * 1000); // 30 detik
    const plan = await planDownloadCleanup({
      env: { ...f.env, MEDIA_MIN_FREE_MB: '20', MEDIA_RETENTION_HOURS: '48' },
      rootDir: f.base, now: f.now, apply: true, freeBytes: 1 * 1024 * 1024,
    });
    const deleted = plan.planned.filter(row => row.reason === 'desak-disk').map(row => row.name);
    assert.deepEqual(deleted, ['a-tertua.mp4', 'b-tengah.mp4']);
    assert.equal(await f.exists('data/downloads/a-tertua.mp4'), false);
    assert.equal(await f.exists('data/downloads/c-lagi-dipakai.mp4'), true, 'file muda tidak boleh dihapus walau disk menjerit');
  } finally { await fs.rm(f.base, { recursive: true, force: true }); }
});

test('hapus setelah kirim: hanya file di folder whitelist, bisa dimatikan, file dilindungi ditolak', async () => {
  const f = await fixture();
  try {
    const stored = await f.put('data/downloads/outbox/arsip.mp4', 4 * 1024 * 1024, 0);
    const off = await deleteAfterSend({ archivedPath: stored }, { env: { ...f.env, MEDIA_DELETE_AFTER_SEND: 'off' }, rootDir: f.base });
    assert.equal(off.removed, false);
    assert.match(off.reason, /MEDIA_DELETE_AFTER_SEND=off/);
    assert.equal(await f.exists('data/downloads/outbox/arsip.mp4'), true);
    const on = await deleteAfterSend({ archivedPath: stored }, { env: f.env, rootDir: f.base });
    assert.equal(on.removed, true);
    assert.ok(on.freedBytes > 3 * 1024 * 1024);
    assert.equal(await f.exists('data/downloads/outbox/arsip.mp4'), false);
    const guard = await f.put('data/telegram-store.json', 1024, 0);
    const blocked = await deleteAfterSend({ archivedPath: guard }, { env: f.env, rootDir: f.base });
    assert.equal(blocked.removed, false);
    assert.match(blocked.reason, /dilindungi/);
    assert.equal(await f.exists('data/telegram-store.json'), true);
    const outside = path.join(os.tmpdir(), `di-luar-${path.basename(f.base)}.mp4`);
    await fs.writeFile(outside, Buffer.alloc(1024));
    const escape = await deleteAfterSend({ archivedPath: outside }, { env: f.env, rootDir: f.base });
    assert.equal(escape.removed, false);
    assert.match(escape.reason, /whitelist/);
    await fs.rm(outside, { force: true });
  } finally { await fs.rm(f.base, { recursive: true, force: true }); }
});

test('root whitelist ditolak kalau data/, repo root, atau home; sapuan otomatis bisa dimatikan', async () => {
  const f = await fixture();
  try {
    const roots = cleanupRoots({ env: f.env, rootDir: f.base });
    assert.deepEqual(roots.map(row => row.dir).sort(), [path.join(f.base, 'data/downloads'), path.join(f.base, 'data/media')].sort());
    assert.ok(!cleanupRoots({ env: { DOWNLOAD_ROOT_DIR: 'data' }, rootDir: f.base }).some(row => row.dir === path.join(f.base, 'data')), 'data/ tidak pernah jadi target');
    assert.ok(!cleanupRoots({ env: { DOWNLOAD_ROOT_DIR: '.' }, rootDir: f.base }).some(row => row.dir === f.base), 'repo root tidak pernah jadi target');
    assert.ok(!cleanupRoots({ env: { DOWNLOAD_ROOT_DIR: '/', MEDIA_CACHE_DIR: os.homedir() }, rootDir: f.base }).length, 'filesystem root & home ditolak');
    assert.equal(cleanupRoots({ env: { DOWNLOAD_CLEANUP_EXTRA_DIRS: os.homedir() }, rootDir: f.base }).some(row => row.dir === os.homedir()), false);
    assert.equal(isProtectedPath(path.join(f.base, 'data/cookies.txt')), true);
    assert.equal(isProtectedPath(path.join(f.base, 'data/downloads/outbox/x.mp4')), false);
    const swept = await sweepAfterJob({ env: f.env, rootDir: f.base, now: f.now });
    assert.equal(swept.skipped, false);
    assert.ok('deleted' in swept);
    const off = await sweepAfterJob({ env: { ...f.env, MEDIA_AUTO_SWEEP: 'off' }, rootDir: f.base, now: f.now });
    assert.equal(off.skipped, true);
    assert.equal(cleanupPolicy({}).deleteAfterSend, true, 'default hemat disk: hapus setelah kirim');
    assert.equal(cleanupPolicy({ MEDIA_DELETE_AFTER_SEND: 'off' }).deleteAfterSend, false);
  } finally { await fs.rm(f.base, { recursive: true, force: true }); }
});
