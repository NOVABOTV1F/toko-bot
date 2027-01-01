// Anak proses supervisor untuk bot titipan: tiap bot yang sudah punya token di
// data/titipan dijalankan sebagai poller sendiri, tanpa token pernah muncul di log.
//
//   node scripts/run-titipan.js            -> jalankan semua bot titipan status "aktif"
//   TITIPAN_ENTRY_SCRIPT=telegram/store-poller.js  -> skrip yang dijalankan per bot
//
// Service ini aman ditambahkan ke supervisor walau belum ada bot titipan: tidak ada
// child yang di-spawn, proses langsung keluar normal (supervisor melewati service ini
// sampai ada bot terdaftar). Token bot toko tidak pernah ditimpa, dan bot yang tokennya
// sama dengan token bot toko ditolak supaya tidak menimbulkan 409 double-polling.
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { daftarBotTitipan, bacaTokenTitipan, tandaiGagalTitipan, labelToken } from '../telegram/bot-titipan-auth.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY_BAWAAN = 'telegram/store-poller.js';

export function sidikToken(token) {
  const teks = String(token || '').trim();
  if (!teks) return '';
  return crypto.createHash('sha256').update(teks).digest('hex').slice(0, 16);
}

export function tokenKembar(token, tokenLain) {
  const a = sidikToken(token);
  return Boolean(a) && a === sidikToken(tokenLain);
}

export function rencanakanTitipan({ bots = [], env = process.env } = {}) {
  const entry = String(env?.TITIPAN_ENTRY_SCRIPT || ENTRY_BAWAAN).trim() || ENTRY_BAWAAN;
  const seen = new Set();
  const rencana = [];
  const dilewati = [];
  for (const bot of Array.isArray(bots) ? bots : []) {
    const slug = String(bot?.slug || '').trim();
    if (!slug) continue;
    if (seen.has(slug)) { dilewati.push({ slug, alasan: 'duplikat-di-registry' }); continue; }
    seen.add(slug);
    if (bot.status && bot.status !== 'aktif') { dilewati.push({ slug, alasan: `status-${bot.status}` }); continue; }
    if (!bot.tokenTersimpan) { dilewati.push({ slug, alasan: 'token-belum-ada' }); continue; }
    const script = String(bot.entry || entry).trim() || ENTRY_BAWAAN;
    if (!/\.(js|mjs|cjs)$/.test(script) || script.includes('..') || path.isAbsolute(script)) {
      dilewati.push({ slug, alasan: 'entry-tidak-aman' });
      continue;
    }
    rencana.push({ slug, name: bot.name || slug, buyerId: bot.buyerId || '', entry: script });
  }
  return { rencana, dilewati, entry };
}

export async function jalankanTitipan({
  env = process.env,
  root = ROOT,
  spawnImpl = spawn,
  logger = console,
  daftarImpl = daftarBotTitipan,
  bacaImpl = bacaTokenTitipan,
  gagalImpl = tandaiGagalTitipan,
} = {}) {
  const bot = await daftarImpl({ env });
  const { rencana, dilewati } = rencanakanTitipan({ bots: bot, env });
  const log = (level, teks) => { if (typeof logger?.[level] === 'function') logger[level](teks); };
  for (const skip of dilewati) log('warn', `[titipan] lewati ${skip.slug}: ${skip.alasan}`);

  const tokenToko = String(env.TELEGRAM_STORE_BOT_TOKEN || '').trim();
  const anak = [];
  for (const item of rencana) {
    let token = '';
    try {
      ({ token } = await bacaImpl(item.slug, { env }));
    } catch (error) {
      log('error', `[titipan] ${item.slug}: token tidak terbaca (${error?.code || error?.name || 'error'})`);
      await gagalImpl({ slug: item.slug, pesan: `token tidak terbaca: ${error?.code || error?.name || 'error'}`, env }).catch(() => {});
      continue;
    }
    if (tokenKembar(token, tokenToko)) {
      log('error', `[titipan] ${item.slug}: token sama dengan bot toko (sidik ${sidikToken(token)}) -> dilewati supaya tidak ada dua polling-loop`);
      await gagalImpl({ slug: item.slug, pesan: 'token kembar dengan bot toko', env }).catch(() => {});
      continue;
    }
    const envAnak = {
      ...env,
      TITIPAN_SLUG: item.slug,
      TITIPAN_BUYER_ID: String(item.buyerId || ''),
      TELEGRAM_STORE_BOT_TOKEN: token,
      TELEGRAM_BOT_TOKEN: token,
      TELEGRAM_STORE_MODE: String(env.TITIPAN_STORE_MODE || 'polling'),
    };
    log('log', `[titipan] mulai ${item.slug} (${item.name}) via ${item.entry} token=${labelToken(token)}`);
    const child = spawnImpl(process.execPath, [path.resolve(root, item.entry)], { cwd: root, env: envAnak, stdio: 'inherit' });
    child?.on?.('error', (error) => log('error', `[titipan] ${item.slug}: gagal spawn (${error?.code || 'error'})`));
    child?.on?.('exit', (code, signal) => {
      const sebab = signal || `code-${code}`;
      log('error', `[titipan] ${item.slug} keluar (${sebab}); supervisor akan mencoba lagi.`);
    });
    anak.push(child);
  }
  return { rencana, dilewati, anak };
}

const dijalankanLangsung = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (dijalankanLangsung) {
  await import('./load-env.js').catch(() => {});
  const hasil = await jalankanTitipan({ env: process.env });
  if (!hasil.anak.length) {
    console.log('[titipan] belum ada bot titipan aktif (data/titipan kosong atau status jeda/cabut). Tidak ada proses yang dijalankan.');
    process.exit(0);
  }
  let menutup = false;
  const tutup = () => {
    if (menutup) return;
    menutup = true;
    for (const child of hasil.anak) { try { child?.kill?.('SIGTERM'); } catch { /* sudah mati */ } }
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => { tutup(); process.exit(0); });
  process.on('SIGTERM', () => { tutup(); process.exit(0); });
  for (const child of hasil.anak) {
    child?.on?.('exit', () => {
      if (hasil.anak.every((c) => c?.exitCode !== null || c?.killed)) tutup();
    });
  }
}
