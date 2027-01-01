import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeId, isNumericId, ownerIds, isOwner, jelaskanOwnerEnv, titipanRoot,
  redactSecrets, labelToken, normalisasiSlug,
  beriIzinSambungkan, adaIzinSambungkan, cabutIzinSambungkan,
  bolehSambungkan, pesanTolakSambungkan,
  simpanTokenTitipan, bacaTokenTitipan, bacaBotTitipan, daftarBotTitipan,
  ubahStatusBotTitipan, tandaiGagalTitipan, hapusBotTitipan,
  bacaKapasitasTitipan, simpanKapasitasTitipan, bacaAuditTitipan,
} from './bot-titipan-auth.js';

const OWNER = '10001000';
const BUYER = '22222222';
const ORANG_LAIN = '33333333';
const TOKEN_A = '123456789:AAAAAAAAAAAAAAAAAAAA_cdefghijklmno';
const TOKEN_B = '987654321:BBBBBBBBBBBBBBBBBBBB_cdefghijklmno';
const HARI = 24 * 3600 * 1000;

async function ruang(label = 'titipan') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `toko-${label}-`));
  return { dir, env: { OWNER_CHAT_ID: OWNER, TITIPAN_DATA_DIR: dir } };
}

test('normalizeId menerima number, string, @, spasi, dan objek pesan Telegram', () => {
  assert.equal(normalizeId(123456789), '123456789');
  assert.equal(normalizeId(' 123456789 '), '123456789');
  assert.equal(normalizeId('@123456789'), '123456789');
  assert.equal(normalizeId({ id: 123456789 }), '123456789');
  assert.equal(normalizeId({ from: { id: '123456789' } }), '123456789');
  assert.equal(normalizeId({ chat: { id: 123456789 } }), '123456789');
  assert.equal(normalizeId(null), '');
  assert.equal(normalizeId('bukan-angka'), '');
  assert.equal(isNumericId(OWNER), true);
  assert.equal(isNumericId('OWNER_CHAT_ID'), false);
});

test('ownerIds membaca OWNER_CHAT_ID/OWNER_CHAT_IDS/OWNER_ID dan membuang nilai bukan angka', () => {
  assert.deepEqual(ownerIds({ OWNER_CHAT_ID: '10001000' }), ['10001000']);
  assert.deepEqual(ownerIds({ OWNER_CHAT_ID: ' 10001000 ' }), ['10001000']);
  assert.deepEqual(ownerIds({ OWNER_CHAT_IDS: '10001000, 20002000' }).sort(), ['10001000', '20002000']);
  assert.deepEqual(ownerIds({ OWNER_ID: 10001000 }), ['10001000']);
  assert.deepEqual(ownerIds({ OWNER_CHAT_ID: 'abc' }), []);
  assert.deepEqual(ownerIds({}), []);
});

test('gerbang owner tidak lagi kalah tipe: id number dari Telegram vs string dari env (bug 1)', () => {
  assert.equal(isOwner({ OWNER_CHAT_ID: '10001000' }, 10001000), true);
  assert.equal(isOwner({ OWNER_CHAT_ID: 10001000 }, '10001000'), true);
  assert.equal(isOwner({ OWNER_CHAT_ID: '10001000' }, { id: 10001000 }), true);
  assert.equal(isOwner({ OWNER_CHAT_ID: '10001000' }, 99999999), false);
  const rusak = jelaskanOwnerEnv({ OWNER_CHAT_ID: '@ownerbot' });
  assert.equal(rusak.terisi, true);
  assert.match(rusak.catatan, /bukan angka/);
});

test('OWNER boleh menyambungkan bot mana pun tanpa izin tertulis (bug 3)', async () => {
  const { env } = await ruang('owner');
  const izin = await bolehSambungkan({ env, actor: { id: Number(OWNER) }, slug: 'bot-apa-aja' });
  assert.equal(izin.allowed, true);
  assert.equal(izin.role, 'owner');
  assert.equal(izin.alasan, 'owner');
  assert.equal(izin.pesanBuyer, '');
});

test('BUYER tanpa izin ditolak dengan pesan yang tidak menyebut owner/authorized (bug 2)', async () => {
  const { env } = await ruang('tanpaizin');
  const izin = await bolehSambungkan({ env, actor: { id: Number(BUYER) }, slug: 'sinta-bot' });
  assert.equal(izin.allowed, false);
  assert.equal(izin.alasan, 'belum_ada_izin');
  assert.doesNotMatch(izin.pesanBuyer, /owner|authorized/i);
  assert.match(izin.pesanBuyer, /Sambungkan/);
  assert.match(izin.detailOwner, /id=22222222/);
});

test('izin Sambungkan tahan restart: dibaca ulang dari disk oleh proses baru', async () => {
  const { dir } = await ruang('restart');
  const env = { OWNER_CHAT_ID: OWNER, TITIPAN_DATA_DIR: dir };
  await beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-budi', orderId: 'TDL-01' });
  // modul baru = proses baru setelah pm2 restart, hanya status di disk yang tersisa
  const modulProsesBaru = await import(`./bot-titipan-auth.js?restart=${process.pid}-${Date.now()}`);
  const izin = await modulProsesBaru.bolehSambungkan({ env, actor: { id: Number(BUYER) }, slug: 'bot-budi' });
  assert.equal(izin.allowed, true, 'izin harus tetap ada setelah restart');
  assert.equal(izin.role, 'buyer');
  assert.equal(izin.alasan, 'izin_disk');
  const cek = await modulProsesBaru.adaIzinSambungkan({ env, userId: Number(BUYER), slug: 'bot-budi' });
  assert.equal(cek.ada, true);
  await fs.rm(dir, { recursive: true, force: true });
});

test('izin yang kedaluwarsa tidak lagi membuka gerbang, dan tidak boleh dipakaikan ke buyer lain', async () => {
  const { env } = await ruang('kadaluarsa');
  await beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-lama', ttlMs: 60_000, now: Date.now() - HARI });
  const lama = await bolehSambungkan({ env, actor: { id: Number(BUYER) }, slug: 'bot-lama' });
  assert.equal(lama.allowed, false);
  assert.equal(lama.alasan, 'belum_ada_izin');
  const orangLain = await bolehSambungkan({ env, actor: { id: Number(ORANG_LAIN) }, slug: 'bot-lama' });
  assert.equal(orangLain.allowed, false);
});

test('hanya buyer yang punya pesanan yang boleh membuka izin untuk slug-nya', async () => {
  const { env } = await ruang('actor');
  await assert.rejects(() => beriIzinSambungkan({ env, actor: Number(ORANG_LAIN), userId: BUYER, slug: 'bot-budi' }), /owner atau buyer itu sendiri/);
  await assert.rejects(() => cabutIzinSambungkan({ env, actor: Number(ORANG_LAIN), userId: BUYER, slug: 'bot-budi' }), /Tidak berhak/);
  await beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-budi' });
  const cabut = await cabutIzinSambungkan({ env, actor: Number(OWNER), userId: BUYER, slug: 'bot-budi' });
  assert.equal(cabut.dihapus, 1);
  const izin = await bolehSambungkan({ env, actor: { id: Number(BUYER) }, slug: 'bot-budi' });
  assert.equal(izin.allowed, false);
});

test('token hanya masuk file privat 0600; registry dan return tidak memuat token mentah', async () => {
  const { dir, env } = await ruang('vault');
  await beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'sinta-bot' });
  const hasil = await simpanTokenTitipan({ env, actor: Number(BUYER), slug: 'SINTA-BOT', name: 'Sinta Bot', token: TOKEN_A, buyerId: BUYER, orderId: 'TDL-777', spec: 'Ultra 30 hari' });
  assert.equal(hasil.ok, true);
  assert.equal(hasil.slug, 'sinta-bot');
  assert.equal(JSON.stringify(hasil).includes(TOKEN_A), false, 'return tidak boleh memuat token');
  assert.equal(hasil.bot.tokenLabel.includes(TOKEN_A), false);
  const pathToken = path.join(dir, 'bots', 'sinta-bot.json');
  const isiToken = await fs.readFile(pathToken, 'utf8');
  assert.ok(isiToken.includes(TOKEN_A), 'file token harus menyimpan token');
  const stat = await fs.stat(pathToken);
  if (process.platform !== 'win32') assert.equal(stat.mode & 0o077, 0, 'file token tidak boleh bisa dibaca user lain');
  const registry = await fs.readFile(path.join(dir, 'registry.json'), 'utf8');
  assert.equal(registry.includes(TOKEN_A), false, 'registry.json tidak boleh memuat token');
  assert.match(registry, /bots\/sinta-bot\.json/);
  const audit = await fs.readFile(path.join(dir, 'audit.json'), 'utf8');
  assert.equal(audit.includes(TOKEN_A), false, 'audit tidak boleh memuat token');
  await fs.rm(dir, { recursive: true, force: true });
});

test('slug dinormalisasi, format token buruk ditolak sebelum ada yang ditulis', async () => {
  const { dir, env } = await ruang('validasi');
  await beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-cantik' });
  await assert.rejects(() => simpanTokenTitipan({ env, actor: Number(BUYER), slug: 'bot-cantik', token: 'bukan-token', buyerId: BUYER }), (error) => error.code === 'TITIPAN_TOKEN_FORMAT' && /Format token Telegram/.test(error.message));
  await assert.rejects(() => simpanTokenTitipan({ env, actor: Number(BUYER), slug: '../../etc/passwd', token: TOKEN_A, buyerId: BUYER }), (error) => error.code === 'TITIPAN_SLUG_INVALID');
  await assert.rejects(() => simpanTokenTitipan({ env, actor: Number(ORANG_LAIN), slug: 'bot-cantik', token: TOKEN_A, buyerId: ORANG_LAIN }), (error) => error.code === 'TITIPAN_FORBIDDEN');
  const bot = await bacaBotTitipan('bot-cantik', { env });
  assert.equal(bot, null, 'percobaan gagal tidak boleh meninggalkan bot terdaftar');
  await fs.rm(dir, { recursive: true, force: true });
});

test('buyer hanya bisa menyambungkan bot miliknya sendiri, bukan bot orang lain', async () => {
  const { dir, env } = await ruang('milik');
  await beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-milik-budi' });
  await simpanTokenTitipan({ env, actor: Number(BUYER), slug: 'bot-milik-budi', token: TOKEN_A, buyerId: BUYER });
  const izin = await bolehSambungkan({ env, actor: { id: Number(ORANG_LAIN) }, slug: 'bot-milik-budi' });
  assert.equal(izin.allowed, false);
  assert.equal(izin.alasan, 'bukan_bot_anda');
  assert.doesNotMatch(izin.pesanBuyer, /owner|authorized/i);
  // buyer lama tetap boleh menimpa botnya sendiri setelah restart (registry jadi bukti kedua)
  const modulBaru = await import(`./bot-titipan-auth.js?milik=${Date.now()}`);
  const lanjut = await modulBaru.bolehSambungkan({ env, actor: { id: Number(BUYER) }, slug: 'bot-milik-budi' });
  assert.equal(lanjut.allowed, true);
  assert.ok(['izin_disk', 'pemilik_terdaftar'].includes(lanjut.alasan));
  await fs.rm(dir, { recursive: true, force: true });
});

test('kapasitas dibaca dari disk (tahan restart), dipatok untuk buyer, dan owner bisa menaikkan', async () => {
  const { dir, env } = await ruang('kapasitas');
  const bawaan = await bacaKapasitasTitipan({ env });
  assert.deepEqual({ maxBots: bawaan.maxBots, maxPerUser: bawaan.maxPerUser }, { maxBots: 2, maxPerUser: 1 });
  await simpanKapasitasTitipan({ env, actor: Number(OWNER), maxBots: 4, maxPerUser: 2 });
  const modulBaru = await import(`./bot-titipan-auth.js?kap=${Date.now()}`);
  const simpan = await modulBaru.bacaKapasitasTitipan({ env });
  assert.equal(simpan.maxBots, 4);
  assert.equal(simpan.maxPerUser, 2);
  await assert.rejects(() => simpanKapasitasTitipan({ env, actor: Number(BUYER), maxBots: 99 }), (error) => error.code === 'TITIPAN_FORBIDDEN');
  await modulBaru.beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-1' });
  await modulBaru.beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-2' });
  await modulBaru.beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-3' });
  await modulBaru.simpanTokenTitipan({ env, actor: Number(BUYER), slug: 'bot-1', token: TOKEN_A, buyerId: BUYER });
  await modulBaru.simpanTokenTitipan({ env, actor: Number(BUYER), slug: 'bot-2', token: TOKEN_A, buyerId: BUYER });
  await assert.rejects(() => modulBaru.simpanTokenTitipan({ env, actor: Number(BUYER), slug: 'bot-3', token: TOKEN_A, buyerId: BUYER }), (error) => error.code === 'TITIPAN_KAPASITAS_USER');
  await modulBaru.simpanTokenTitipan({ env, actor: Number(OWNER), slug: 'bot-3', token: TOKEN_A, buyerId: OWNER });
  await fs.rm(dir, { recursive: true, force: true });
});

test('supervisor bisa baca token untuk menjalankan bot; bot yang belum ada token tidak membuat proses palsu', async () => {
  const { dir, env } = await ruang('supervisor');
  await beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-ani' });
  await simpanTokenTitipan({ env, actor: Number(BUYER), slug: 'bot-ani', name: 'Ani Bot', token: TOKEN_B, buyerId: BUYER });
  const dibaca = await bacaTokenTitipan('bot-ani', { env });
  assert.equal(dibaca.token, TOKEN_B);
  assert.equal(dibaca.name, 'Ani Bot');
  await assert.rejects(() => bacaTokenTitipan('bot-hantu', { env }), (error) => error.code === 'ENOENT');
  const daftar = await daftarBotTitipan({ env });
  assert.equal(daftar.length, 1);
  assert.equal(daftar[0].tokenTersimpan, true);
  assert.equal(JSON.stringify(daftar).includes(TOKEN_B), false);
  await fs.rm(dir, { recursive: true, force: true });
});

test('status per bot: owner atau buyer bot itu saja, dan kegagalan supervisor terekam tanpa token', async () => {
  const { dir, env } = await ruang('status');
  await beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-ani' });
  await simpanTokenTitipan({ env, actor: Number(BUYER), slug: 'bot-ani', token: TOKEN_B, buyerId: BUYER });
  const jeda = await ubahStatusBotTitipan({ env, actor: Number(OWNER), slug: 'bot-ani', status: 'jeda' });
  assert.equal(jeda.bot.status, 'jeda');
  await assert.rejects(() => ubahStatusBotTitipan({ env, actor: Number(ORANG_LAIN), slug: 'bot-ani', status: 'cabut' }), (error) => error.code === 'TITIPAN_FORBIDDEN');
  await assert.rejects(() => ubahStatusBotTitipan({ env, actor: Number(BUYER), slug: 'bot-ani', status: 'reboot' }), /Status bot titipan tidak dikenal/);
  const gagal = await tandaiGagalTitipan({ env, slug: 'bot-ani', pesan: `401 Unauthorized token=${TOKEN_B}` });
  assert.equal(gagal.bot.status, 'gagal');
  assert.equal(gagal.bot.lastError.includes(TOKEN_B), false);
  await fs.rm(dir, { recursive: true, force: true });
});

test('hapus bot titipan hanya menyentuh slug itu: token file hilang, bot lain dan data toko utuh', async () => {
  const { dir, env } = await ruang('hapus');
  await fs.writeFile(path.join(dir, 'bots-placeholder.txt'), 'x');
  await beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-satu' });
  await beriIzinSambungkan({ env, actor: Number(OWNER), userId: OWNER, slug: 'bot-dua' });
  await simpanTokenTitipan({ env, actor: Number(BUYER), slug: 'bot-satu', token: TOKEN_A, buyerId: BUYER });
  await simpanTokenTitipan({ env, actor: Number(OWNER), slug: 'bot-dua', token: TOKEN_B, buyerId: OWNER });
  await assert.rejects(() => hapusBotTitipan({ env, actor: Number(BUYER), slug: 'bot-dua' }), (error) => error.code === 'TITIPAN_FORBIDDEN');
  const hapus = await hapusBotTitipan({ env, actor: Number(BUYER), slug: 'bot-satu' });
  assert.equal(hapus.ok, true);
  assert.equal(hapus.sisaBot, 1);
  await assert.rejects(() => fs.access(path.join(dir, 'bots', 'bot-satu.json')), (error) => error.code === 'ENOENT');
  const sisa = await fs.readFile(path.join(dir, 'bots', 'bot-dua.json'), 'utf8');
  assert.ok(sisa.includes(TOKEN_B));
  await fs.readFile(path.join(dir, 'bots-placeholder.txt'));
  const izinLama = await adaIzinSambungkan({ env, userId: BUYER, slug: 'bot-satu' });
  assert.equal(izinLama.ada, false);
  await fs.rm(dir, { recursive: true, force: true });
});

test('titipanRoot tidak pernah menunjuk ke luar data/titipan walau env kosong', () => {
  const root = titipanRoot({ OWNER_CHAT_ID: OWNER }, '/home/toko/toko-bot');
  assert.equal(root, path.join('/home/toko/toko-bot', 'data', 'titipan'));
  assert.equal(titipanRoot({ TITIPAN_DATA_DIR: 'data/titipan-x' }, '/srv/app'), path.join('/srv/app', 'data/titipan-x'));
});

test('redactSecrets membuang token, URL bot, dan pasangan KEY=secret dari teks error', () => {
  const teks = `HTTP 401 getUpdates https://api.telegram.org/bot${TOKEN_A}/getUpdates gagal TELEGRAM_STORE_BOT_TOKEN=${TOKEN_A} owner=${OWNER}`;
  const bersih = redactSecrets(teks);
  assert.equal(bersih.includes(TOKEN_A), false);
  assert.match(bersih, /<token-bot>|<redaksi>/);
  assert.match(bersih, /api\.telegram\.org\/bot<token>/);
  assert.equal(labelToken(TOKEN_A).includes(TOKEN_A), false);
  assert.match(labelToken(TOKEN_A), /token disembunyikan/);
});

test('pesan penolakan: owner dapat detail teknis, buyer hanya pesan bersih', async () => {
  const { dir, env } = await ruang('pesan');
  const izinBuyer = await bolehSambungkan({ env, actor: { id: Number(BUYER) }, slug: 'bot-kosong' });
  const teksBuyer = pesanTolakSambungkan({ izin: izinBuyer, actor: Number(BUYER), env });
  assert.match(teksBuyer, /^Gagal menyimpan token\./);
  assert.doesNotMatch(teksBuyer, /owner\/authorized/i);
  assert.doesNotMatch(teksBuyer, /10001000/);
  const izinOwner = await bolehSambungkan({ env, actor: { id: 'bukan-angka' }, slug: '' });
  const teksOwner = pesanTolakSambungkan({ izin: izinOwner, actor: Number(OWNER), env, error: new Error(`Telegram 401: token ${TOKEN_A} ditolak`) });
  assert.match(teksOwner, /kamu owner/);
  assert.match(teksOwner, /Penyebab teknis/);
  assert.equal(teksOwner.includes(TOKEN_A), false);
  await fs.rm(dir, { recursive: true, force: true });
});

test('audit mencatat tindakan sambungkan tanpa token dan dibatasi jumlahnya', async () => {
  const { dir, env } = await ruang('audit');
  await beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-ani', note: `token=${TOKEN_A}` });
  await simpanTokenTitipan({ env, actor: Number(BUYER), slug: 'bot-ani', token: TOKEN_A, buyerId: BUYER });
  const rows = await bacaAuditTitipan({ env, limit: 5 });
  assert.ok(rows.length >= 1);
  assert.match(rows[0].action, /token-simpan/);
  const isi = await fs.readFile(path.join(dir, 'audit.json'), 'utf8');
  assert.equal(isi.includes(TOKEN_A), false);
  await fs.rm(dir, { recursive: true, force: true });
});

test('dua proses yang menulis bersamaan tidak saling menimpa (file lock)', async () => {
  const { dir, env } = await ruang('lock');
  await Promise.all([
    simpanKapasitasTitipan({ env, actor: Number(OWNER), maxBots: 3, maxPerUser: 3 }),
    beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-a' }),
    beriIzinSambungkan({ env, actor: Number(BUYER), userId: BUYER, slug: 'bot-b' }),
  ]);
  const kapasitas = await bacaKapasitasTitipan({ env });
  assert.equal(kapasitas.maxBots, 3);
  const a = await adaIzinSambungkan({ env, userId: BUYER, slug: 'bot-a' });
  const b = await adaIzinSambungkan({ env, userId: BUYER, slug: 'bot-b' });
  assert.equal(a.ada && b.ada, true);
  await fs.rm(dir, { recursive: true, force: true });
});
