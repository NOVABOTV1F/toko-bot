/**
 * Pembersih file hasil downloader (whitelist-only, tidak pernah menyentuh data/).
 *
 * Kenapa perlu: setiap /play atau /tt menulis folder kerja `yt-<uuid>` di folder unduhan.
 * Kalau prosesnya mati di tengah (restart bot, 403, kehabisan disk), folder itu tinggal
 * sebagai yatim; begitu juga file `*.part` dari yt-dlp. Di disk 4 GB, 180 MB yatim itu
 * bikin sesak dan jadi penyebab download gagal lagi.
 *
 * Aturan keamanan (wajib):
 *  - HANYA folder yang di-whitelist: folder unduhan (default data/downloads) dan cache media
 *    (default data/media), ditambah opsi env DOWNLOAD_CLEANUP_EXTRA_DIRS.
 *  - Root itu sendiri tidak boleh `data/`, repo root, atau nenek moyang path yang dilindungi.
 *  - File dilindungi tidak pernah dihapus meski ada di dalam root: telegram-store.json,
 *    telegram-store-settings.json, titipan*, approvals, sesi WhatsApp/pairing, *.env, cookies.
 *  - Symbolic link dilewati; setiap file diverifikasi masih di dalam root setelah realpath
 *    (cegah nyasar / traversal), dan hanya file biasa yang dihapus (bukan folder).
 *  - Dry-run adalah default; penghapusan butuh apply eksplisit.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const MB = 1024 * 1024;
const PROTECTED_NAMES = [
  'telegram-store.json', 'telegram-store-settings.json', 'titipan.json', 'titipan-sources.json',
  'approvals.json', 'bans.json', 'queue.json', 'store.json', 'anime-waitlist.json', 'linadigital.env',
];
const PROTECTED_PATTERNS = [
  /(^|[._/])(env|key|pem|p12|pfx)$/i,
  /(^|\/)\.env/i,
  /cookies?(\.|$)/i,
  /(creds|session|pairing|device)/i,
  /^titipan/i,
  /^approvals/i,
  /^wa[-_.].*(creds|session|pairing)/i,
];
const PROTECTED_DIRS = ['titipan', 'approvals', 'research', 'vps', 'code-agent', 'sessions', 'wa-auth', 'store', 'node_modules', '.git', 'keystore'];
const PART_PATTERNS = [/\.(part|ytdl|temp|tmp|partial)$/i, /\.f\d{2,6}\.[a-z0-9]+$/i];
const JOB_DIR_PATTERN = /^yt(-|_)/i;

const flagOn = value => !/^(0|false|off|none|no)$/i.test(String(value ?? '1').trim());
const num = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/** Kebijakan cleanup dari env (semuanya boleh disetel di linadigital.env). */
export function cleanupPolicy(env = process.env) {
  return {
    retentionMs: num(env.MEDIA_RETENTION_HOURS, 24) * 60 * 60 * 1000,
    tempMs: num(env.MEDIA_TEMP_MAX_MINUTES, 30) * 60 * 1000,
    // File yang baru dibuat dianggap sedang dipakai job berjalan -> jangan dihapus walau disk mendesak.
    freshMs: num(env.MEDIA_FRESH_GUARD_MINUTES, 5) * 60 * 1000,
    minFreeBytes: num(env.MEDIA_MIN_FREE_MB, 300) * MB,
    // File yang sudah terkirim tidak perlu disimpan dua kali di disk kecil.
    deleteAfterSend: flagOn(env.MEDIA_DELETE_AFTER_SEND),
    autoSweep: flagOn(env.MEDIA_AUTO_SWEEP),
  };
}

/** Root yang boleh disapu. Semua di luar daftar ini tidak pernah disentuh. */
export function cleanupRoots({ env = process.env, rootDir = process.cwd() } = {}) {
  const base = path.resolve(String(rootDir || '.'));
  const raw = [
    { name: 'unduhan', dir: String(env.DOWNLOAD_ROOT_DIR || 'data/downloads') },
    { name: 'cache media', dir: String(env.MEDIA_CACHE_DIR || 'data/media') },
  ];
  for (const extra of String(env.DOWNLOAD_CLEANUP_EXTRA_DIRS || '').split(',')) {
    const value = extra.trim();
    if (value) raw.push({ name: 'tambahan', dir: value });
  }
  const dataDir = path.join(base, 'data');
  const deniedDirs = new Set([path.sep, base, dataDir, os.homedir(), process.cwd()].filter(Boolean).map(x => path.resolve(x)));
  const roots = [];
  for (const row of raw) {
    const dir = path.resolve(base, row.dir);
    // Tidak pernah: filesystem root, home, repo root, folder data/ itu sendiri.
    if (deniedDirs.has(dir)) continue;
    const insideRepo = dir.startsWith(base + path.sep);
    // Di luar repo hanya boleh kalau memang disetel owner lewat env (eksplisit), bukan lewat EXTRA dirs yang namanya mencurigakan.
    if (!insideRepo && row.name === 'tambahan') continue;
    const basename = path.basename(dir).toLowerCase();
    if (basename === 'data' || (row.name !== 'cache media' && PROTECTED_DIRS.includes(basename))) continue;
    roots.push({ name: row.name, dir, rel: insideRepo ? (path.relative(base, dir) || path.basename(dir)) : dir });
  }
  return roots;
}

/** File yang tidak boleh dihapus walaupun kebetulan ada di dalam root whitelist. */
export function isProtectedPath(filePath) {
  const full = path.resolve(String(filePath || ''));
  const base = path.basename(full);
  const segments = full.split(path.sep).map(seg => seg.toLowerCase());
  if (PROTECTED_NAMES.includes(base.toLowerCase())) return true;
  if (segments.some(seg => PROTECTED_DIRS.includes(seg))) return true;
  if (PROTECTED_PATTERNS.some(pattern => pattern.test(base) || pattern.test(full))) return true;
  return false;
}

function classify({ file, now, policy, pressure, oldest = false }) {
  const ageMs = Math.max(0, now - file.mtimeMs);
  if (file.inJobDir && ageMs >= policy.tempMs) return 'folder-kerja-yatim';
  if (PART_PATTERNS.some(pattern => pattern.test(file.name)) && ageMs >= policy.tempMs) return 'sisa-parsial';
  if (ageMs >= policy.retentionMs) return 'kadaluarsa';
  if (pressure && oldest && ageMs >= policy.freshMs) return 'desak-disk';
  return null;
}

async function walk(dir, out, { inJobDir = false } = {}) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;                       // jangan ikut link ke luar root
    if (entry.isDirectory()) await walk(full, out, { inJobDir: inJobDir || JOB_DIR_PATTERN.test(entry.name) });
    else if (entry.isFile()) {
      let stat;
      try { stat = await fs.stat(full); } catch { continue; }
      out.push({ path: full, name: entry.name, size: stat.size, mtimeMs: stat.mtimeMs, inJobDir });
    }
  }
  return out;
}

function mb(bytes) { return Math.round((Number(bytes) || 0) / MB * 10) / 10; }

/** Pemakaian disk (statfs, fallback: tidak tersedia). */
export async function diskSnapshot(target = process.cwd()) {
  try {
    if (typeof fs.statfs !== 'function') return null;
    const info = await fs.statfs(path.resolve(String(target || '.')));
    const total = info.blocks * info.bsize;
    const free = info.bavail * info.bsize;
    if (!Number.isFinite(total) || !total) return null;
    return { totalBytes: total, freeBytes: free, usedBytes: total - free, percentUsed: Math.round(((total - free) / total) * 100) };
  } catch { return null; }
}

/**
 * Hitung dulu, hapus kemudian. `apply=false` (default) hanya melaporkan.
 * rows berisi file yang AKAN dihapus; kept berisi contoh yang sengaja dibiarkan.
 */
export async function planDownloadCleanup({ env = process.env, rootDir = process.cwd(), now = Date.now(), apply = false, freeBytes = null } = {}) {
  const policy = cleanupPolicy(env);
  const roots = cleanupRoots({ env, rootDir });
  const skippedProtected = [];
  const all = [];
  for (const root of roots) {
    const found = await walk(root.dir, []);
    for (const file of found) {
      if (isProtectedPath(file.path)) { skippedProtected.push(file.name); continue; }
      all.push({ ...file, rootName: root.name, relPath: root.rel + '/' + path.relative(root.dir, file.path) });
    }
  }
  const totals = { files: all.length, bytes: all.reduce((sum, row) => sum + row.size, 0) };
  const pressure = Number.isFinite(Number(freeBytes)) && Number(freeBytes) > 0 && Number(freeBytes) < policy.minFreeBytes;
  const perRoot = {};
  for (const root of roots) {
    const rows = all.filter(row => row.rootName === root.name);
    perRoot[root.name] = { dir: root.rel, files: rows.length, bytes: rows.reduce((sum, row) => sum + row.size, 0) };
  }
  const ordered = [...all].sort((a, b) => a.mtimeMs - b.mtimeMs);
  let budget = pressure ? Math.max(0, policy.minFreeBytes - Number(freeBytes || 0)) : 0;
  const planned = [];
  const kept = [];
  ordered.forEach((file, index) => {
    const reason = classify({ file, now, policy, pressure, oldest: pressure ? budget > 0 : false });
    if (reason) {
      planned.push({ ...file, reason });
      budget = Math.max(0, budget - file.size);
    } else if (kept.length < 5 && file.size > 5 * MB) {
      kept.push({ path: file.relPath, size: file.size, reason: file.size > 0 ? 'masih baru / masih dipakai' : 'kosong' });
    }
    void index;
  });
  const plannedBytes = planned.reduce((sum, row) => sum + row.size, 0);
  const biggest = [...all].sort((a, b) => b.size - a.size).slice(0, 5)
    .map(row => ({ path: row.relPath, size: row.size, ageHours: Math.round((now - row.mtimeMs) / 3600000 * 10) / 10 }));
  const result = {
    ok: true, apply, policy, roots, perRoot, totals, pressure, biggest,
    planned, plannedBytes, kept, skippedProtected: [...new Set(skippedProtected)],
    freeBytes: Number.isFinite(Number(freeBytes)) ? Number(freeBytes) : null,
    summary: `Sebelum: ${mb(totals.bytes)} MB (${totals.files} file) · akan dihapus: ${mb(plannedBytes)} MB (${planned.length} file) · sisa: ${mb(Math.max(0, totals.bytes - plannedBytes))} MB`,
  };
  if (!apply) return result;

  let deleted = 0;
  let deletedFiles = 0;
  const failed = [];
  for (const file of planned) {
    try {
      // Verifikasi ulang sedekat mungkin ke eksekusi: masih file biasa, masih di root, tidak dilindungi.
      const real = await fs.realpath(file.path).catch(() => file.path);
      if (isProtectedPath(real)) { failed.push({ name: file.name, why: 'dilindungi' }); continue; }
      const inside = roots.some(root => real === root.dir || real.startsWith(root.dir + path.sep));
      if (!inside) { failed.push({ name: file.name, why: 'di luar whitelist' }); continue; }
      const stat = await fs.stat(real);
      if (!stat.isFile()) { failed.push({ name: file.name, why: 'bukan file biasa' }); continue; }
      await fs.unlink(real);
      deleted += stat.size;
      deletedFiles += 1;
    } catch (error) {
      failed.push({ name: file.name, why: String(error?.message || error).slice(0, 80) });
    }
  }
  for (const root of roots) await removeEmptyDirs(root.dir, root.dir);
  return {
    ...result,
    deleted, deletedFiles, failed,
    freedNote: `Sebelum: ${mb(totals.bytes)} MB → Sesudah: ${mb(Math.max(0, totals.bytes - deleted))} MB (hapus ${deletedFiles} file, ${mb(deleted)} MB)`,
  };
}

/** Ringkasan satu baris untuk /cekdisk & /cekdownloader. */
export function formatDiskSnapshot(snapshot, { label = '' } = {}) {
  if (!snapshot) return '💽 Disk: statfs tidak tersedia di runtime ini — cek manual `df -h .` di server.';
  return `💽 Disk${label ? ` ${label}` : ''}: total ${mb(snapshot.totalBytes)} MB · terpakai ${mb(snapshot.usedBytes)} MB (${snapshot.percentUsed}%) · bebas ${mb(snapshot.freeBytes)} MB`;
}

/** Laporan ruangkan per folder whitelist (dipakai /cekdisk). */
export function formatCleanupPlan(plan, { apply = false } = {}) {
  const lines = [];
  lines.push(apply ? '🧹 BERSIH-BERSIH DOWNLOAD (DIEKSEKUSI)' : '🧹 RENCANA BERSIH-BERSIH DOWNLOAD (belum ada yang dihapus)');
  lines.push(plan.summary);
  for (const [name, row] of Object.entries(plan.perRoot || {})) {
    lines.push(`   ${name}: ${row.dir} · ${row.files} file · ${mb(row.bytes)} MB`);
  }
  const top = (plan.planned || []).slice(0, 8);
  if (top.length) {
    lines.push('   Yang dihapus' + (apply ? '' : ' (rencana)') + ':');
    for (const file of top) lines.push(`   • ${file.relPath} · ${mb(file.size)} MB · ${file.reason}`);
    if ((plan.planned || []).length > top.length) lines.push(`   • +${plan.planned.length - top.length} file lain`);
  } else {
    lines.push('   Tidak ada file yatim/kadaluarsa. Yang ada masih baru (di bawah batas simpan).');
  }
  if ((plan.kept || []).length) lines.push(`   Disimpan (masih muda): ${plan.kept.map(row => `${row.path} ${mb(row.size)} MB`).join(', ')}`);
  if ((plan.skippedProtected || []).length) lines.push(`   DILINDUNGI, tidak disentuh: ${plan.skippedProtected.slice(0, 6).join(', ')}`);
  if (plan.pressure) lines.push(`   ⚠️ Ruang bebas di bawah ${mb(plan.policy.minFreeBytes)} MB → file tertua ikut disapu.`);
  if (apply) {
    lines.push(plan.freedNote || 'Tidak ada yang terhapus.');
    if ((plan.failed || []).length) lines.push(`   Gagal hapus ${plan.failed.length}: ${plan.failed.slice(0, 4).map(row => `${row.name} (${row.why})`).join(', ')}`);
  } else if (plan.planned?.length) {
    lines.push('');
    lines.push('Belum ada yang dihapus. Ketik `/bersihin ya` untuk mengeksekusi daftar di atas.');
  }
  lines.push('Aman: hanya folder unduhan + cache media. data/*.json, titipan, approvals, sesi WA, .env, cookies tidak pernah disentuh.');
  return lines.join('\n');
}

/** Hapus salinan server setelah file berhasil dikirim (hemat disk; default ON). */
export async function deleteAfterSend(file, { env = process.env, rootDir = process.cwd() } = {}) {
  const policy = cleanupPolicy(env);
  if (!policy.deleteAfterSend) return { removed: false, reason: 'MEDIA_DELETE_AFTER_SEND=off' };
  const target = String(file?.archivedPath || file?.outboxPath || '').trim();
  if (!target) return { removed: false, reason: 'tidak ada salinan server' };
  if (isProtectedPath(target)) return { removed: false, reason: 'file dilindungi' };
  const roots = cleanupRoots({ env, rootDir });
  let real = target;
  try { real = await fs.realpath(target); } catch { /* sudah hilang */ }
  const inside = roots.some(root => real === root.dir || real.startsWith(root.dir + path.sep));
  if (!inside) return { removed: false, reason: 'di luar folder whitelist' };
  const stat = await fs.stat(real).catch(() => null);
  if (!stat || !stat.isFile()) return { removed: false, reason: 'sudah tidak ada' };
  try {
    await fs.unlink(real);
    return { removed: true, freedBytes: stat.size, path: real };
  } catch (error) {
    return { removed: false, reason: String(error?.message || error).slice(0, 80) };
  }
}

/** Sapuan otomatis kecil (dipanggil setelah job selesai); aman dipanggil berkali-kali. */
export async function sweepAfterJob({ env = process.env, rootDir = process.cwd(), now = Date.now() } = {}) {
  const policy = cleanupPolicy(env);
  if (!policy.autoSweep) return { skipped: true, reason: 'MEDIA_AUTO_SWEEP=off' };
  const snapshot = await diskSnapshot(rootDir);
  const plan = await planDownloadCleanup({
    env, rootDir, now, apply: true,
    // Sapuan otomatis hanya ambil yatim/kadaluarsa; mode desak-disk saat bebas < batas.
    freeBytes: snapshot?.freeBytes ?? null,
  });
  return { skipped: false, deleted: plan.deleted, deletedFiles: plan.deletedFiles, freedNote: plan.freedNote, pressure: plan.pressure };
}

export { MB as CLEANUP_MB, os as cleanupOs };

/** Laporan ruang + isi folder whitelist untuk /cekdisk. */
export function formatDiskReport(plan, snapshot) {
  const lines = [formatDiskSnapshot(snapshot, { label: plan?.roots?.[0]?.dir })];
  lines.push('Folder yang dipantau downloader:');
  for (const [name, row] of Object.entries(plan?.perRoot || {})) {
    lines.push(`   ${name} (${row.dir}): ${row.files} file · ${mb(row.bytes)} MB`);
  }
  if (!Object.keys(plan?.perRoot || {}).length) lines.push('   (tidak ada folder whitelist yang aktif — cek DOWNLOAD_ROOT_DIR / MEDIA_CACHE_DIR)');
  if ((plan?.biggest || []).length) {
    lines.push('Terbesar saat ini:');
    for (const row of plan.biggest) lines.push(`   • ${row.path} · ${mb(row.size)} MB · umur ${row.ageHours} jam`);
  } else lines.push('Folder unduhan masih kosong.');
  lines.push(`Kebijakan: simpan ${Math.round(plan.policy.retentionMs / 3600000)} jam · yatim/folder kerja >${Math.round(plan.policy.tempMs / 60000)} menit · target bebas ${mb(plan.policy.minFreeBytes)} MB · hapus setelah kirim: ${plan.policy.deleteAfterSend ? 'ON' : 'off'}`);
  lines.push('Ketik /bersihin untuk lihat daftar (dry-run), /bersihin ya untuk eksekusi.');
  return lines.join('\n');
}

/** Hapus folder kosong sisa job (tidak pernah menghapus root whitelist itu sendiri). */
async function removeEmptyDirs(dir, root) {
  let entries;
  try { entries = await fs.readdir(dir); } catch { return; }
  for (const name of entries) {
    const full = path.join(dir, name);
    try { if ((await fs.stat(full)).isDirectory()) await removeEmptyDirs(full, root); } catch { /* lewati */ }
  }
  if (dir === root) return;
  try { await fs.rmdir(dir); } catch { /* masih ada isinya */ }
}
