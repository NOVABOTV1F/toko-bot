// Diagnosa alur "Sambungkan" bot titipan. HANYA MEMBACA: tidak menulis file,
// tidak memanggil Telegram, tidak restart proses. Aman dijalankan di server.
//
//   cd ~/toko-bot && node scripts/cek-sambungkan.js
//   node scripts/cek-sambungkan.js --kode      (tampilkan potongan kode gerbang)
//   node scripts/cek-sambungkan.js --json      (satu objek JSON, buat ditempel ke chat)
//
// Token, isi linadigital.env, dan nilai secret tidak pernah ditampilkan; semua
// potongan kode disaring dulu lewat redactSecrets.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { ownerIds, jelaskanOwnerEnv, titipanRoot, redactSecrets, labelToken } from '../telegram/bot-titipan-auth.js';
import { enabledServices } from './service-config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR_SCAN = ['telegram', 'scripts', 'api', 'bot/src', 'src'];
const LEWATI = new Set(['node_modules', '.git', 'data', 'dist', 'tools', '.next', 'coverage']);
const MAKS_FILE = 600_000;

const POLA = [
  { id: 'pesan_tolak', label: 'Pesan "Pastikan kamu owner/authorized"', re: /pastikan kamu owner|owner\/authorized/i },
  { id: 'handler', label: 'Handler / tombol Sambungkan', re: /(?:callback|action|tombol|handler|data)[^\n]{0,24}sambungkan|sambungkan[^\n]{0,24}(?:button|tombol|callback|data_|action)/i },
  { id: 'banding_ketat', label: 'Perbandingan id yang rawan beda tipe', re: /(===|!==)\s*(Number\(|String\()?\s*(OWNER|env\.OWNER|process\.env\.OWNER|ownerChat|ownerId|ADMIN_ID)/ },
  { id: 'banding_balik', label: 'Perbandingan id versi lain', re: /(OWNER|ownerChat|ownerId|ADMIN_ID)\s*(===|!==)\s*[^=]/ },
  { id: 'flag_memori', label: 'Flag/antrean yang cuma hidup di memori', re: /^(?:let|var)\s+\w*(?:sambung|pending|connect|izin|titipan)\w*\s*=\s*new (Map|Set|\[)/i },
  { id: 'modul_baru', label: 'Sudah pakai modul bot-titipan-auth', re: /bot-titipan-auth/ },
  { id: 'simpan_token', label: 'Titik penyimpanan token', re: /(simpanToken\w*|tokenFile|writeFile\s*\([^)]{0,40}token|bots[\\/][^\s)]{1,40}\.json)/ },
];

const DIRI_SENDIRI = new Set(['scripts/cek-sambungkan.js', 'telegram/bot-titipan-auth.js']);

function aman(value, max = 150) { return redactSecrets(value, max); }

export async function daftarFileScan(root = ROOT) {
  const keluar = [];
  const antre = [root];
  while (antre.length) {
    const dir = antre.pop();
    let entries = [];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const entri of entries) {
      const full = path.join(dir, entri.name);
      if (entri.isDirectory()) {
        if (!LEWATI.has(entri.name)) antre.push(full);
        continue;
      }
      if (!/\.(js|mjs|cjs|ts)$/.test(entri.name)) continue;
      if (/\.test\.(js|mjs|cjs)$/.test(entri.name)) continue;
      try { const stat = await fs.stat(full); if (stat.size <= MAKS_FILE) keluar.push(full); } catch { /* skip */ }
    }
  }
  return keluar.sort();
}

export async function pindaiKode(root = ROOT) {
  const files = await daftarFileScan(root);
  const temuan = [];
  for (const file of files) {
    let isi;
    try { isi = await fs.readFile(file, 'utf8'); } catch { continue; }
    if (!/sambungkan|titipan|owner/i.test(isi)) continue;
    const relatif = path.relative(root, file).split(path.sep).join('/');
    if (DIRI_SENDIRI.has(relatif)) continue;
    const baris = isi.split('\n');
    baris.forEach((teks, index) => {
      const kena = POLA.filter(p => p.re.test(teks)).map(p => p.id);
      if (!kena.length) return;
      temuan.push({ file: relatif, line: index + 1, pola: kena, teks: aman(teks.trim(), 160) });
    });
  }
  return { files: files.length, temuan };
}

export function potonganKode(temuan, isiFile, radius = 3) {
  const baris = isiFile.split('\n');
  const mulai = Math.max(0, temuan.line - 1 - radius);
  const akhir = Math.min(baris.length, temuan.line + radius);
  return baris.slice(mulai, akhir).map((teks, i) => `${mulai + i + 1}| ${aman(teks, 160)}`).join('\n');
}

function barisEnv(env) {
  const out = ['LINGKUNGAN'];
  const owner = jelaskanOwnerEnv(env);
  out.push(`- Node ${process.version} · platform ${process.platform} · cwd ${process.cwd()}`);
  out.push(`- OWNER_CHAT_ID: ${owner.terisi ? `terisi, hasil normalisasi [${owner.ids.join(', ') || '(kosong)'}]` : 'KOSONG'} · ${owner.catatan}`);
  out.push(`- TELEGRAM_STORE_BOT_TOKEN: ${env.TELEGRAM_STORE_BOT_TOKEN ? labelToken(env.TELEGRAM_STORE_BOT_TOKEN) : 'KOSONG'}`);
  out.push(`- TELEGRAM_OWNER_BOT_TOKEN: ${env.TELEGRAM_OWNER_BOT_TOKEN ? labelToken(env.TELEGRAM_OWNER_BOT_TOKEN) : 'KOSONG'}`);
  out.push(`- data titipan di: ${titipanRoot(env, ROOT)}`);
  out.push(`- service yang dijalankan npm start: ${enabledServices(env).map(([label]) => label).join(', ') || '(tidak ada)'}`);
  return out;
}

async function periksaDisk(env) {
  const root = titipanRoot(env, ROOT);
  const baris = ['ISI DISK (data/titipan)'];
  const daftar = [];
  for (const nama of ['approvals.json', 'registry.json', 'settings.json', 'audit.json']) {
    try {
      const stat = await fs.stat(path.join(root, nama));
      daftar.push({ nama, mode: (stat.mode & 0o777).toString(8) });
    } catch { daftar.push({ nama, hilang: true }); }
  }
  for (const item of daftar) {
    baris.push(`- ${item.nama}: ${item.hilang ? 'BELUM ADA (normal kalau belum pernah ada bot titipan)' : `ada, permission ${item.mode}${item.mode !== '600' ? ' → longgarankan jadi 600' : ''}`}`);
  }
  const baca = async (nama) => {
    try { return JSON.parse(await fs.readFile(path.join(root, nama), 'utf8')); } catch { return null; }
  };
  const [approvals, registry, audit] = await Promise.all([baca('approvals.json'), baca('registry.json'), baca('audit.json')]);
  const rows = Array.isArray(approvals?.rows) ? approvals.rows : [];
  const kini = Date.now();
  const hidup = rows.filter(r => new Date(r.expiresAt).getTime() > kini);
  baris.push(`- izin tersimpan: ${rows.length} baris, ${hidup.length} masih berlaku, ${rows.length - hidup.length} kedaluwarsa`);
  const bots = Array.isArray(registry?.bots) ? registry.bots : [];
  baris.push(`- bot terdaftar: ${bots.length}${bots.length ? ` (${bots.map(b => `${b.slug}:${b.status || '?'}`).join(', ')})` : ''}`);
  for (const bot of bots) {
    const token = path.join(root, String(bot.tokenFile || `bots/${bot.slug}.json`));
    let tokenAda = false, tokenMode = '-';
    try { const stat = await fs.stat(token); tokenAda = true; tokenMode = (stat.mode & 0o777).toString(8); } catch { /* belum */ }
    baris.push(`  - ${bot.slug}: buyer=${bot.buyerId || '?'}, status=${bot.status || '?'}, token=${tokenAda ? `ada (${tokenMode})` : 'TIDAK ADA'}, error="${bot.lastError ? aman(bot.lastError, 90) : '(bersih)'}"`);
  }
  const audits = Array.isArray(audit?.rows) ? audit.rows.slice(-5) : [];
  baris.push(`- 5 aksi terakhir: ${audits.length ? audits.map(a => `${a.action}/${a.slug || '-'}${a.ok ? '' : '(gagal)'}`).join(', ') : '(belum ada)'}`);
  // self-check: token tidak boleh nyasar ke file non-vault
  const bocor = [];
  for (const [nama, data] of [['registry.json', registry], ['audit.json', audit], ['approvals.json', approvals]]) {
    const teks = JSON.stringify(data || {});
    if (/\b\d{5,}:[A-Za-z0-9_-]{30,}\b/.test(teks)) bocor.push(nama);
  }
  try {
    const isiBots = await fs.readdir(path.join(root, 'bots')).catch(() => []);
    for (const nama of isiBots.filter(n => n.endsWith('.json'))) {
      const teks = await fs.readFile(path.join(root, 'bots', nama), 'utf8').catch(() => '');
      if (/bots[\\/].*\.json/.test(teks) === false && nama) continue;
    }
  } catch { /* folder bots belum ada */ }
  baris.push(`- ${bocor.length ? `BAHAYA: token mentah ditemukan di ${bocor.join(', ')} → pindahkan ke file 0600 di bots/` : 'aman: tidak ada token mentah di registry/audit/approvals'}`);
  return baris;
}

function rekomendasi(temuan, env) {
  const out = ['REKOMENDASI'];
  const oleh = (id) => temuan.filter(t => t.pola.includes(id));
  const tolak = oleh('pesan_tolak');
  const pakaiModul = oleh('modul_baru').length > 0;
  if (tolak.length) out.push(`- Pesan penolak ada di: ${tolak.slice(0, 6).map(t => `${t.file}:${t.line}`).join(', ')} -> ganti gerbangnya dengan bolehSambungkan() dari telegram/bot-titipan-auth.js.`);
  else out.push('- Pesan "Pastikan kamu owner/authorized" tidak ditemukan di kode yang ke-scan. Kemungkinan handler batch 4 belum di-commit, atau pesannya dirakit dari template lain: cek data/titipan dan log store-poller.');
  const banding = [...oleh('banding_ketat'), ...oleh('banding_balik')];
  if (banding.length) out.push(`- Perbandingan id rawan beda tipe di ${banding.slice(0, 8).map(t => `${t.file}:${t.line}`).join(', ')} -> pakai isOwner(env, msg.from) / normalizeId().`);
  const memori = oleh('flag_memori');
  if (memori.length) out.push(`- Flag izin di memori (hilang saat restart) di ${memori.map(t => `${t.file}:${t.line}`).join(', ')} -> ganti dengan beriIzinSambungkan() + adaIzinSambungkan().`);
  if (!ownerIds(env).length) out.push('- OWNER_CHAT_ID kosong/bukan angka. Isi di linadigital.env (chmod 600) lalu restart penuh. Ini bisa membuat owner sendiri ikut ditolak.');
  if (!pakaiModul) out.push('- Modul telegram/bot-titipan-auth.js belum dipakai file mana pun. Tempel wiring di docs/PANDUAN-SAMBUNGAN.md ke handler batch 4, lalu restart supervisor.');
  out.push('- Setelah diubah: node --check telegram/<file>.js && npm test, lalu restart supervisor (bukan reload) supaya data/titipan dibaca ulang.');
  return out;
}

export async function bangunLaporan({ env = process.env, root = ROOT, denganKode = false, json = false } = {}) {
  const { files, temuan } = await pindaiKode(root);
  const laporan = {
    waktu: new Date().toISOString(),
    host: os.hostname(),
    node: process.version,
    ownerIds: ownerIds(env),
    ownerEnv: jelaskanOwnerEnv(env),
    jumlahFileDiscan: files,
    temuan,
    disk: [],
  };
  const baris = [...barisEnv(env), '', `KODE (${files} file discan, ${temuan.length} baris menarik)`];
  const prioritas = ['pesan_tolak', 'modul_baru', 'flag_memori', 'banding_ketat', 'banding_balik', 'simpan_token', 'handler'];
  for (const id of prioritas) {
    const kena = temuan.filter(t => t.pola.includes(id));
    if (!kena.length) continue;
    baris.push(`- ${POLA.find(p => p.id === id).label}: ${kena.length} (${kena.slice(0, 4).map(t => `${t.file}:${t.line}`).join(', ')}${kena.length > 4 ? ', ...' : ''})`);
  }
  if (denganKode) {
    baris.push('', 'POTONGAN KODE (sudah disunting dari token)');
    const pilih = temuan.filter(t => t.pola.some(id => ['pesan_tolak', 'flag_memori', 'banding_ketat', 'banding_balik'].includes(id))).slice(0, 12);
    const cache = new Map();
    for (const t of pilih) {
      if (!cache.has(t.file)) {
        try { cache.set(t.file, await fs.readFile(path.join(root, t.file), 'utf8')); } catch { cache.set(t.file, ''); }
      }
      baris.push(`# ${t.file}:${t.line}`, potonganKode(t, cache.get(t.file)), '');
    }
    if (!pilih.length) baris.push('(tidak ada baris yang cocok untuk ditampilkan)');
  } else {
    baris.push('', '(pakai --kode untuk menampilkan potongan kode gerbang; tetap aman karena token disunting)');
  }
  const disk = await periksaDisk(env).catch(error => [`- gagal baca data/titipan: ${aman(error?.message, 120)}`]);
  laporan.disk = disk;
  baris.push('', ...disk, '', ...rekomendasi(temuan, env), '', 'Tempel output ini ke chat: tidak ada token di dalamnya.');
  laporan.teks = baris.join('\n');
  if (json) return JSON.stringify(laporan, null, 2);
  return laporan.teks;
}

const dijalankanLangsung = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (dijalankanLangsung) {
  const muat = await import('./load-env.js').catch(() => null);
  if (!muat) console.warn('(catatan: scripts/load-env.js tidak ketemu, pakai environment proses)');
  console.log(await bangunLaporan({ env: process.env, denganKode: process.argv.includes('--kode'), json: process.argv.includes('--json') }));
}
