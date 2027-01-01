/**
 * Gerbang "Sambungkan" bot titipan — tahan restart.
 *
 * Tiga bug yang diperbaiki modul ini:
 * 1. Perbandingan id memakai tipe berbeda (msg.from.id number vs OWNER_CHAT_ID string
 *    dari linadigital.env) atau `===` ketat, sehingga OWNER sendiri ikut ditolak.
 * 2. Izin "boleh sambungkan" dari alur bayar + konfirmasi "Yes?" hanya disimpan di
 *    memori, jadi setelah server restart buyer dianggap bukan siapa-siapa.
 * 3. Semua sebab kegagalan ditutup dengan satu pesan "Pastikan kamu owner/authorized",
 *    sehingga tidak ada yang tahu apa yang sebenarnya bocor.
 *
 * Aturan yang dipakai:
 * - OWNER boleh menyambungkan bot titipan mana pun.
 * - BUYER hanya bot miliknya sendiri: harus ada izin tersimpan (disk) atau bot itu
 *   sudah terdaftar atas namanya.
 * - Izin, registry, kapasitas, dan audit ditulis ke data/titipan/ (folder 0700,
 *   file 0600). Folder data/ sudah dikecualikan .gitignore, jadi tidak pernah ke git.
 * - Token mentah HANYA ada di data/titipan/bots/<slug>.json. Registry, audit, hasil
 *   fungsi, log, dan pesan chat tidak pernah memuat token penuh.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const TOKEN_SHAPE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
const SLUG_SHAPE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const STATUS_BOT = new Set(['aktif', 'jeda', 'cabut', 'gagal']);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const bool = value => /^(1|true|yes|on)$/i.test(String(value ?? '').trim());
const intAtau = (value, min, max, fallback) => {
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
};
const sekarangISO = value => (value instanceof Date ? value.toISOString() : String(value || new Date().toISOString()));

/** id Telegram boleh number, string, "@123", { id: 123 }, atau { from: { id } } — selalu jadi string angka. */
export function normalizeId(value) {
  if (value === null || value === undefined) return '';
  let raw = value;
  for (let i = 0; i < 4 && raw && typeof raw === 'object'; i += 1) {
    raw = raw.id ?? raw.from?.id ?? raw.chat?.id ?? raw.userId ?? raw.actor ?? raw.OWNER_CHAT_ID ?? '';
  }
  const teks = String(raw).trim().replace(/^@/, '');
  return /^-?\d{1,20}$/.test(teks) ? teks : '';
}

export function isNumericId(value) { return /^\d{1,20}$/.test(normalizeId(value)); }

/** Semua id owner yang diterima env: OWNER_CHAT_ID, OWNER_CHAT_IDS, OWNER_ID (alias lama). */
export function ownerIds(env = process.env) {
  const keluar = new Set();
  for (const key of ['OWNER_CHAT_ID', 'OWNER_CHAT_IDS', 'OWNER_ID', 'OWNER_IDS', 'TELEGRAM_OWNER_CHAT_ID']) {
    for (const part of String(env?.[key] ?? '').split(/[,;\s]+/)) {
      const id = normalizeId(part);
      if (/^\d{1,20}$/.test(id)) keluar.add(id);
    }
  }
  return [...keluar];
}

export function isOwner(env = process.env, actor) {
  const id = normalizeId(actor);
  if (!id) return false;
  return ownerIds(env).includes(id);
}

/** Diagnosa cepat kenapa gerbang owner meleset, tanpa menyentuh nilai rahasia. */
export function jelaskanOwnerEnv(env = process.env) {
  const mentah = String(env?.OWNER_CHAT_ID ?? env?.OWNER_ID ?? '').trim();
  const ids = ownerIds(env);
  if (!mentah) return { terisi: false, ids, catatan: 'OWNER_CHAT_ID/OWNER_ID kosong di env → tidak ada yang dianggap owner.' };
  if (!ids.length) return { terisi: true, ids, catatan: `OWNER_CHAT_ID="${mentah.slice(0, 24)}" bukan angka Telegram → perbandingan id selalu gagal.` };
  if (mentah !== ids.join(',')) return { terisi: true, ids, catatan: 'OWNER_CHAT_ID mengandung spasi/pemisih ekstra; sudah dinormalisasi saat dibandingkan.' };
  return { terisi: true, ids, catatan: 'OWNER_CHAT_ID terisi dan formatnya angka.' };
}

export function titipanRoot(env = process.env, cwd = process.cwd()) {
  const atur = String(env?.TITIPAN_DATA_DIR || '').trim();
  return path.resolve(cwd, atur || path.join('data', 'titipan'));
}

const approvalFile = env => path.join(titipanRoot(env), 'approvals.json');
const registryFile = env => path.join(titipanRoot(env), 'registry.json');
const settingsFile = env => path.join(titipanRoot(env), 'settings.json');
const auditFile = env => path.join(titipanRoot(env), 'audit.json');
const tokenFile = (env, slug) => path.join(titipanRoot(env), 'bots', `${slug}.json`);

function pidHidup(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

async function bacaJson(file, fallback) {
  let raw;
  try { raw = await fs.readFile(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch {
    const rusak = new Error(`File data titipan rusak: ${path.basename(file)}. Perbaiki/isi ulang file itu sebelum lanjut.`);
    rusak.code = 'TIPIPAN_DATA_RUSAK';
    throw rusak;
  }
  return parsed ?? fallback;
}

async function tulisJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.rename(temp, file);
    await fs.chmod(file, 0o600);
  } catch (error) {
    await fs.unlink(temp).catch(() => {});
    throw error;
  }
}

const antreanProses = new Map();

async function ambilKunci(lockPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs, token = crypto.randomUUID();
  while (Date.now() < deadline) {
    try {
      const handle = await fs.open(lockPath, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }));
      await handle.close();
      return async () => {
        try {
          const current = JSON.parse(await fs.readFile(lockPath, 'utf8'));
          if (current?.token === token) await fs.unlink(lockPath);
        } catch { /* kunci sudah hilang, tidak apa-apa */ }
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let masihHidup = false;
      try {
        const current = JSON.parse(await fs.readFile(lockPath, 'utf8'));
        const berumur = Date.now() - Number(current?.createdAt || 0);
        masihHidup = pidHidup(Number(current?.pid)) && berumur <= timeoutMs;
      } catch { masihHidup = false; }
      if (!masihHidup) { await fs.unlink(lockPath).catch(() => {}); continue; }
      await delay(20 + Math.floor(Math.random() * 40));
    }
  }
  const macet = new Error('Data bot titipan sedang dipakai proses lain; coba lagi sebentar.');
  macet.code = 'TIPIPAN_SIBUK';
  throw macet;
}

/** Kunci in-process + file lock: dua proses (store poller & supervisor) tidak saling menimpa. */
export async function denganKunciTitipan(name, fn, { env = process.env, timeoutMs = 8000 } = {}) {
  const root = titipanRoot(env);
  await fs.mkdir(path.join(root, 'bots'), { recursive: true, mode: 0o700 });
  const key = `${root}:${name}`;
  const ekor = antreanProses.get(key) || Promise.resolve();
  let bukaGerbang;
  const gerbang = new Promise(resolve => { bukaGerbang = resolve; });
  const rantai = ekor.then(() => gerbang);
  antreanProses.set(key, rantai);
  await ekor.catch(() => {});
  const lepasKunci = await ambilKunci(path.join(root, `${name}.lock`), timeoutMs);
  try {
    return await fn();
  } finally {
    await lepasKunci().catch(() => {});
    bukaGerbang();
    if (antreanProses.get(key) === rantai) antreanProses.delete(key);
  }
}

/** Redaksi wajib sebelum teks apa pun masuk log/chat/audit: token, URL bot, secret key=value. */
export function redactSecrets(value, maxLen = 500) {
  let teks = String(value ?? '');
  teks = teks.replace(/https?:\/\/api\.telegram\.org\/bot[^/\s"']+/gi, 'https://api.telegram.org/bot<token>');
  teks = teks.replace(/\b\d{5,}:[A-Za-z0-9_-]{25,}\b/g, '<token-bot>');
  teks = teks.replace(/((?:[A-Z0-9_]*(?:TOKEN|API[_-]?KEY|PASSWORD|SECRET|CREDENTIAL|PRIVATE[_-]?KEY)[A-Z0-9_]*)\s*[:=]\s*)(["'`]?)([^\s,;"'`)]{4,})/gi, '$1$2<redaksi>');
  return teks.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

export function labelToken(token) {
  const teks = String(token || '').trim();
  if (!teks) return '(kosong)';
  const titik = teks.indexOf(':');
  if (titik < 0) return `<${teks.length} karakter, format bukan "angka:token">`;
  return `${teks.slice(0, titik)}:${teks.slice(titik + 1, titik + 4)}… (${teks.length} karakter, token disembunyikan)`;
}

export function normalisasiSlug(value) {
  const mentah = String(value ?? '').trim().toLowerCase();
  if (mentah.includes('/') || mentah.includes('\\') || mentah.includes('..')) return '';
  return mentah.replace(/\.json$/, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/* ------------------------------ izin (tahan restart) ------------------------------ */

async function bacaApprovals(env) {
  const data = await bacaJson(approvalFile(env), { version: 1, rows: [] });
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  return rows.filter(row => row && typeof row === 'object' && row.userId && row.slug);
}

/** Simpan hak "boleh pencet Sambungkan" ke disk supaya server restart tidak menghapusnya. */
export async function beriIzinSambungkan({ actor, userId, slug, orderId = '', ttlMs, note = '', env = process.env, now = Date.now() } = {}) {
  const target = normalizeId(userId);
  if (!/^\d{1,20}$/.test(target)) { const e = new Error('ID Telegram penerima izin tidak valid.'); e.code = 'TITIPAN_ID_INVALID'; throw e; }
  const slugBersih = normalisasiSlug(slug);
  if (!SLUG_SHAPE.test(slugBersih)) { const e = new Error('Nama bot titipan tidak valid untuk izin Sambungkan.'); e.code = 'TITIPAN_SLUG_INVALID'; throw e; }
  const peminta = normalizeId(actor);
  if (!(peminta === target || isOwner(env, peminta))) { const e = new Error('Hanya owner atau buyer itu sendiri yang bisa membuka izin Sambungkan.'); e.code = 'TITIPAN_FORBIDDEN'; throw e; }
  const masaBerlaku = intAtau(ttlMs ?? env.TITIPAN_IZIN_TTL_MS, 60_000, 365 * 24 * 3600_000, 7 * 24 * 3600_000);
  return denganKunciTitipan('approvals', async () => {
    const rows = await bacaApprovals(env);
    const baris = {
      id: crypto.randomUUID(),
      userId: target,
      slug: slugBersih,
      orderId: String(orderId || '').trim().slice(0, 60),
      grantedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + masaBerlaku).toISOString(),
      note: redactSecrets(note, 160),
    };
    const ganti = rows.findIndex(row => row.userId === target && row.slug === slugBersih);
    if (ganti >= 0) rows[ganti] = baris; else rows.push(baris);
    const bersih = rows.filter(row => new Date(row.expiresAt).getTime() > now).slice(-200);
    await tulisJson(approvalFile(env), { version: 1, rows: bersih });
    return { ok: true, slug: slugBersih, userId: target, expiresAt: baris.expiresAt, dipbarui: ganti >= 0 };
  }, { env });
}

export async function adaIzinSambungkan({ userId, slug, env = process.env, now = Date.now() } = {}) {
  const target = normalizeId(userId), slugBersih = normalisasiSlug(slug);
  if (!target || !slugBersih) return { ada: false, baris: null };
  const rows = await bacaApprovals(env);
  const baris = rows.find(row => row.userId === target && row.slug === slugBersih && new Date(row.expiresAt).getTime() > now) || null;
  return { ada: Boolean(baris), baris };
}

export async function cabutIzinSambungkan({ actor, userId, slug, env = process.env } = {}) {
  const peminta = normalizeId(actor), target = normalizeId(userId), slugBersih = normalisasiSlug(slug);
  if (!(isOwner(env, peminta) || peminta === target)) { const e = new Error('Tidak berhak mencabut izin Sambungkan.'); e.code = 'TITIPAN_FORBIDDEN'; throw e; }
  return denganKunciTitipan('approvals', async () => {
    const rows = await bacaApprovals(env);
    const sisa = rows.filter(row => !(row.userId === target && (!slugBersih || row.slug === slugBersih)));
    await tulisJson(approvalFile(env), { version: 1, rows: sisa });
    return { ok: true, dihapus: rows.length - sisa.length };
  }, { env });
}

/* ------------------------------ registry & token ------------------------------ */

async function bacaRegistry(env) {
  const data = await bacaJson(registryFile(env), { version: 1, bots: [] });
  const bots = Array.isArray(data?.bots) ? data.bots : [];
  return bots.filter(bot => bot && typeof bot === 'object' && bot.slug);
}

export async function daftarBotTitipan({ env = process.env, buyerId = '' } = {}) {
  const bots = await bacaRegistry(env);
  const target = normalizeId(buyerId);
  return (target ? bots.filter(bot => normalizeId(bot.buyerId) === target) : bots)
    .map(bot => ({ ...bot, tokenTersimpan: Boolean(bot.tokenFile) }));
}

export async function bacaBotTitipan(slug, { env = process.env } = {}) {
  const slugBersih = normalisasiSlug(slug);
  const bots = await bacaRegistry(env);
  const bot = bots.find(row => row.slug === slugBersih) || null;
  if (!bot) return null;
  try { await fs.access(tokenFile(env, slugBersih)); bot.tokenTersimpan = true; } catch { bot.tokenTersimpan = false; }
  return { ...bot, tokenTersimpan: Boolean(bot.tokenTersimpan) };
}

/** Supervisor memanggil ini untuk menjalankan bot titipan: satu-satunya tempat token dibaca. */
export async function bacaTokenTitipan(slug, { env = process.env } = {}) {
  const slugBersih = normalisasiSlug(slug);
  if (!SLUG_SHAPE.test(slugBersih)) { const e = new Error('Nama bot titipan tidak valid.'); e.code = 'TITIPAN_SLUG_INVALID'; throw e; }
  const data = await bacaJson(tokenFile(env, slugBersih), null);
  if (!data) { const e = new Error(`Token bot "${slugBersih}" belum tersimpan di server.`); e.code = 'ENOENT'; throw e; }
  const token = String(data.token || '').trim();
  if (!TOKEN_SHAPE.test(token)) { const e = new Error(`File token bot "${slugBersih}" rusak/format salah.`); e.code = 'TITIPAN_TOKEN_RUSAK'; throw e; }
  return { slug: slugBersih, name: String(data.name || slugBersih), token, meta: { ...data, token: undefined } };
}

export async function bacaKapasitasTitipan({ env = process.env } = {}) {
  const settings = await bacaJson(settingsFile(env), { version: 1 }).catch(() => ({ version: 1 }));
  const maxBots = intAtau(settings?.maxBots ?? env?.TITIPAN_MAX_BOTS, 0, 500, 2);
  const maxPerUser = intAtau(settings?.maxPerUser ?? env?.TITIPAN_MAX_PER_USER, 0, 200, 1);
  return { maxBots, maxPerUser, sumber: settings?.maxBots !== undefined ? 'file data/titipan/settings.json' : 'default/env' };
}

export async function simpanKapasitasTitipan({ actor, maxBots, maxPerUser, env = process.env, now = Date.now() } = {}) {
  if (!isOwner(env, actor)) { const e = new Error('Hanya owner yang bisa mengubah kapasitas bot titipan.'); e.code = 'TITIPAN_FORBIDDEN'; throw e; }
  return denganKunciTitipan('settings', async () => {
    const lama = await bacaJson(settingsFile(env), { version: 1 }).catch(() => ({ version: 1 }));
    const baru = {
      version: 1,
      maxBots: intAtau(maxBots ?? lama.maxBots ?? env.TITIPAN_MAX_BOTS, 0, 500, 2),
      maxPerUser: intAtau(maxPerUser ?? lama.maxPerUser ?? env.TITIPAN_MAX_PER_USER, 0, 200, 1),
      updatedAt: new Date(now).toISOString(),
      updatedBy: normalizeId(actor),
    };
    await tulisJson(settingsFile(env), baru);
    return baru;
  }, { env });
}

export async function auditTitipan({ env = process.env, actor = '', action = '', slug = '', ok = true, detail = '', now = Date.now() } = {}) {
  return denganKunciTitipan('audit', async () => {
    const data = await bacaJson(auditFile(env), { version: 1, rows: [] });
    const rows = Array.isArray(data?.rows) ? data.rows : [];
    rows.push({ id: crypto.randomUUID(), at: new Date(now).toISOString(), actor: normalizeId(actor), action: String(action).slice(0, 40), slug: normalisasiSlug(slug), ok: Boolean(ok), detail: redactSecrets(detail, 200) });
    await tulisJson(auditFile(env), { version: 1, rows: rows.slice(-500) });
    return { ok: true };
  }, { env }).catch(() => ({ ok: false }));
}

export async function bacaAuditTitipan({ env = process.env, limit = 10 } = {}) {
  const data = await bacaJson(auditFile(env), { version: 1, rows: [] }).catch(() => ({ version: 1, rows: [] }));
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  return rows.slice(-Math.max(1, Math.min(100, Number(limit) || 10))).reverse();
}

/**
 * Simpan token + daftarkan bot titipan. Token HANYA ditulis ke file 0600.
 * Return tidak pernah memuat token; error yang dilempar sudah diredaksi.
 */
export async function simpanTokenTitipan({ actor, slug, name, token, buyerId, ownerId, orderId = '', spec = '', env = process.env, now = Date.now(), kapasitas = null } = {}) {
  const slugBersih = normalisasiSlug(slug);
  const rawToken = String(token || '').trim();
  const target = normalizeId(buyerId || actor);
  const pemegang = normalizeId(actor);

  if (!SLUG_SHAPE.test(slugBersih)) {
    const error = new Error('Nama bot tidak valid (huruf/angka kecil, strip, maksimal 40 karakter).');
    error.code = 'TITIPAN_SLUG_INVALID';
    throw error;
  }
  if (!TOKEN_SHAPE.test(rawToken)) {
    const error = new Error('Format token Telegram tidak dikenali. Harap: "angka:rantai-panjang" tanpa spasi.');
    error.code = 'TITIPAN_TOKEN_FORMAT';
    throw error;
  }
  if (!/^\d{1,20}$/.test(target)) {
    const error = new Error('ID buyer untuk bot titipan tidak valid.');
    error.code = 'TITIPAN_ID_INVALID';
    throw error;
  }

  return denganKunciTitipan('registry', async () => {
    const izin = await bolehSambungkan({ actor: pemegang || target, slug: slugBersih, orderId, env, now });
    if (!izin.allowed) {
      const error = new Error(izin.detailOwner || 'Akses Sambungkan ditolak.');
      error.code = 'TITIPAN_FORBIDDEN';
      error.izin = izin;
      throw error;
    }
    const bots = await bacaRegistry(env);
    const lama = bots.find(row => row.slug === slugBersih) || null;
    const batas = kapasitas || await bacaKapasitasTitipan({ env });
    if (!lama && izin.role === 'buyer') {
      const milikBuyer = bots.filter(row => normalizeId(row.buyerId) === target && row.status !== 'cabut').length;
      const total = bots.filter(row => row.status !== 'cabut').length;
      if (Number.isFinite(batas.maxPerUser) && milikBuyer >= Number(batas.maxPerUser) && !isOwner(env, pemegang)) {
        const error = new Error(`Bot titipan kamu sudah penuh (${milikBuyer}/${batas.maxPerUser}). Owner bisa menaikkan batas dari ⚙️ Kapasitas.`);
        error.code = 'TITIPAN_KAPASITAS_USER';
        throw error;
      }
      if (Number.isFinite(batas.maxBots) && total >= Number(batas.maxBots) && !isOwner(env, pemegang)) {
        const error = new Error(`Kapasitas server untuk bot titipan penuh (${total}/${batas.maxBots}). Owner bisa menaikkan batas dari ⚙️ Kapasitas.`);
        error.code = 'TITIPAN_KAPASITAS_SERVER';
        throw error;
      }
    }

    const file = tokenFile(env, slugBersih);
    await tulisJson(file, {
      schema: 1,
      slug: slugBersih,
      name: String(name || lama?.name || slugBersih).replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 64),
      token: rawToken,
      buyerId: target,
      ownerId: normalizeId(ownerId || env.OWNER_CHAT_ID || env.OWNER_ID),
      orderId: String(orderId || '').trim().slice(0, 60),
      spec: String(spec || '').replace(/[\u0000-\u001f]/g, '').slice(0, 300),
      createdAt: lama?.createdAt || new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    });
    await fs.chmod(file, 0o600).catch(() => {});

    const entri = {
      slug: slugBersih,
      name: String(name || lama?.name || slugBersih).replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 64),
      buyerId: target,
      ownerId: normalizeId(ownerId || env.OWNER_CHAT_ID || env.OWNER_ID),
      orderId: String(orderId || '').trim().slice(0, 60),
      spec: String(spec || '').replace(/[\u0000-\u001f]/g, '').slice(0, 300),
      status: lama?.status && lama.status !== 'gagal' ? lama.status : 'aktif',
      tokenFile: path.relative(titipanRoot(env), file).split(path.sep).join('/'),
      tokenLabel: labelToken(rawToken),
      createdAt: lama?.createdAt || new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      lastError: '',
    };
    const index = bots.findIndex(row => row.slug === slugBersih);
    if (index >= 0) bots[index] = entri; else bots.push(entri);
    await tulisJson(registryFile(env), { version: 1, bots });

    await auditTitipan({ env, actor: pemegang || target, action: lama ? 'token-perbarui' : 'token-simpan', slug: slugBersih, ok: true, detail: `role=${izin.role}; ${entri.tokenLabel}`, now });
    return { ok: true, slug: slugBersih, baru: !lama, role: izin.role, bot: { ...entri }, tokenFile: entri.tokenFile };
  }, { env });
}

export async function ubahStatusBotTitipan({ actor, slug, status, env = process.env, now = Date.now() } = {}) {
  const slugBersih = normalisasiSlug(slug);
  if (!STATUS_BOT.has(status)) { const e = new Error('Status bot titipan tidak dikenal.'); e.code = 'TITIPAN_STATUS_INVALID'; throw e; }
  const pemegang = normalizeId(actor);
  return denganKunciTitipan('registry', async () => {
    const bots = await bacaRegistry(env);
    const bot = bots.find(row => row.slug === slugBersih);
    if (!bot) { const e = new Error(`Bot titipan "${slugBersih}" tidak ditemukan.`); e.code = 'TITIPAN_TIDAK_ADA'; throw e; }
    if (!isOwner(env, pemegang) && normalizeId(bot.buyerId) !== pemegang) {
      const e = new Error('Bot ini bukan milikmu.');
      e.code = 'TITIPAN_FORBIDDEN';
      throw e;
    }
    bot.status = status;
    bot.updatedAt = new Date(now).toISOString();
    bot.updatedBy = pemegang;
    await tulisJson(registryFile(env), { version: 1, bots });
    await auditTitipan({ env, actor: pemegang, action: `status-${status}`, slug: slugBersih, ok: true, detail: '', now });
    return { ok: true, bot: { ...bot } };
  }, { env });
}

export async function tandaiGagalTitipan({ slug, pesan = '', env = process.env, now = Date.now() } = {}) {
  const slugBersih = normalisasiSlug(slug);
  return denganKunciTitipan('registry', async () => {
    const bots = await bacaRegistry(env);
    const bot = bots.find(row => row.slug === slugBersih);
    if (!bot) return { ok: false };
    bot.lastError = redactSecrets(pesan, 200);
    bot.lastErrorAt = new Date(now).toISOString();
    bot.status = bot.status === 'cabut' ? 'cabut' : 'gagal';
    await tulisJson(registryFile(env), { version: 1, bots });
    return { ok: true, bot: { ...bot } };
  }, { env });
}

/** Hapus satu bot saja: file token slug itu + entri registry-nya. Tidak pernah menyentuh data/ lain. */
export async function hapusBotTitipan({ actor, slug, env = process.env, now = Date.now() } = {}) {
  const slugBersih = normalisasiSlug(slug);
  const pemegang = normalizeId(actor);
  if (!SLUG_SHAPE.test(slugBersih)) { const e = new Error('Nama bot titipan tidak valid.'); e.code = 'TITIPAN_SLUG_INVALID'; throw e; }
  return denganKunciTitipan('registry', async () => {
    const bots = await bacaRegistry(env);
    const bot = bots.find(row => row.slug === slugBersih);
    if (!bot) { const e = new Error(`Bot titipan "${slugBersih}" tidak ditemukan.`); e.code = 'TITIPAN_TIDAK_ADA'; throw e; }
    if (!isOwner(env, pemegang) && normalizeId(bot.buyerId) !== pemegang) {
      const e = new Error('Bot ini bukan milikmu.');
      e.code = 'TITIPAN_FORBIDDEN';
      throw e;
    }
    const tokenPath = tokenFile(env, slugBersih);
    await fs.rm(tokenPath, { force: true });
    await fs.rm(`${tokenPath}.lock`, { force: true });
    const approvalRows = await bacaApprovals(env);
    await tulisJson(approvalFile(env), { version: 1, rows: approvalRows.filter(row => !(row.slug === slugBersih)) });
    const sisa = bots.filter(row => row.slug !== slugBersih);
    await tulisJson(registryFile(env), { version: 1, bots: sisa });
    await auditTitipan({ env, actor: pemegang, action: 'hapus-bot', slug: slugBersih, ok: true, detail: `sisa=${sisa.length}`, now });
    return { ok: true, slug: slugBersih, tokenDihapus: true, sisaBot: sisa.length };
  }, { env });
}

/* ------------------------------ gerbang utama ------------------------------ */

const PESAN_BELUM_IZIN = 'Belum ada izin sambungkan untuk bot ini atas nama akunmu. Ulangi dari tombol Sambungkan di pesananmu; kalau masih gagal, kirim /bantuan.';
const PESAN_BUKAN_PUNYA = 'Bot ini bukan milikmu. Kamu cuma bisa menyambungkan bot titipan yang kamu pesan sendiri.';
const PESAN_ID_DITOLAK = 'Aku tidak mengenali ID Telegram kamu di alur ini. Kirim /start di bot toko sekali lagi, lalu coba Sambungkan.';

/**
 * SATU-SATUNYA tempat keputusan "boleh simpan token ini?" dibuat.
 * Tidak ada `===` antar tipe, tidak ada flag memori: semuanya dari env + disk.
 */
export async function bolehSambungkan({ env = process.env, actor, slug, orderId = '', now = Date.now() } = {}) {
  const pemegang = normalizeId(actor);
  const slugBersih = normalisasiSlug(slug);
  const owner = jelaskanOwnerEnv(env);
  const hasil = {
    allowed: false, role: null, alasan: '', actor: pemegang, slug: slugBersih,
    ownerIds: owner.ids, pesanBuyer: '', detailOwner: '',
  };
  const untukOwner = (tambah) => {
    hasil.detailOwner = `${hasil.detailOwner ? `${hasil.detailOwner} ` : ''}${tambah}`;
  };

  if (!/^\d{1,20}$/.test(pemegang)) {
    hasil.alasan = 'actor_tidak_dikenal';
    hasil.pesanBuyer = PESAN_ID_DITOLAK;
    untukOwner(`actor="${redactSecrets(String(actor ?? ''), 40)}" tidak jadi ID numerik; cek dari.id / from_is_di message.`);
    if (!owner.terisi) untukOwner(owner.catatan);
    return hasil;
  }
  if (owner.ids.length && pemegang && owner.ids.includes(pemegang)) {
    hasil.allowed = true;
    hasil.role = 'owner';
    hasil.alasan = 'owner';
    hasil.pesanBuyer = '';
    return hasil;
  }
  if (!owner.terisi) untukOwner(`OWNER_CHAT_ID bermasalah: ${owner.catatan}`);

  if (!SLUG_SHAPE.test(slugBersih)) {
    hasil.alasan = 'slug_tidak_valid';
    hasil.pesanBuyer = 'Nama bot titipan tidak terbaca. Ulangi dari tombol Sambungkan di pesananmu.';
    untukOwner(`slug mentah="${redactSecrets(String(slug ?? ''), 40)}" → dinormalisasi "${slugBersih}" (huruf kecil, angka/tanda baca di depan? harus huruf/angka).`);
    return hasil;
  }

  const izin = await adaIzinSambungkan({ userId: pemegang, slug: slugBersih, env, now }).catch(error => { untukOwner(`baca izin gagal: ${redactSecrets(error?.message, 160)}`); return { ada: false }; });
  if (izin.ada) {
    hasil.allowed = true;
    hasil.role = 'buyer';
    hasil.alasan = 'izin_disk';
    hasil.pesanBuyer = '';
    return hasil;
  }

  const terdaftar = await bacaBotTitipan(slugBersih, { env }).catch(() => null);
  if (terdaftar && normalizeId(terdaftar.buyerId) === pemegang) {
    hasil.allowed = true;
    hasil.role = 'buyer';
    hasil.alasan = 'pemilik_terdaftar';
    hasil.pesanBuyer = '';
    return hasil;
  }

  hasil.alasan = terdaftar ? 'bukan_bot_anda' : 'belum_ada_izin';
  hasil.pesanBuyer = terdaftar ? PESAN_BUKAN_PUNYA : PESAN_BELUM_IZIN;
  untukOwner(`id=${pemegang}; owner=${owner.ids.join(',') || '(kosong)'}; izinDisk=${izin.ada ? 'ya' : 'tidak'}; buyerTerdaftar=${terdaftar ? normalizeId(terdaftar.buyerId) : '(belum ada)'}`);
  return hasil;
}

/**
 * Teks balasan saat gagal: buyer dapat pesan bersih, owner dapat detail mentah
 * (sudah diredaksi dari token/URL).
 */
export function pesanTolakSambungkan({ izin, actor, env = process.env, error = null } = {}) {
  const pemegang = normalizeId(actor);
  const pemilik = isOwner(env, pemegang);
  const alasanBuyer = izin?.pesanBuyer || PESAN_BELUM_IZIN;
  const dasar = `Gagal menyimpan token.\n${alasanBuyer}`;
  const teknis = error ? `Penyebab teknis: ${redactSecrets(error?.message || error, 240)}` : '';
  if (pemilik) {
    const detail = [izin?.detailOwner, teknis].filter(Boolean).join(' | ');
    return `${dasar}\n\n(kamu owner, ini detail teknis — jangan diteruskan ke buyer)\n${detail || `id=${pemegang}; owner=${ownerIds(env).join(',') || '(kosong)'}`}`;
  }
  return `${dasar}\n\nOwner sudah dikabari. Token tidak disimpan, jadi tidak ada yang rusak.`;
}
