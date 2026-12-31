import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const STORE_DURATIONS = Object.freeze([25, 30, 35, 40, 45, 50]);
export const STORE_PLANS = Object.freeze({ telegram: 'Bot Telegram', whatsapp: 'Bot WhatsApp' });
export const STORE_TIERS = Object.freeze({
  free: { label: 'Free', summary: 'Paket dasar untuk uji coba; fitur dan kapasitas dibatasi.', specs: '1 layanan dasar, kapasitas/fitur terbatas; detail final mengikuti konfigurasi owner.' },
  standard: { label: 'Standard', summary: 'Paket standar untuk penggunaan ringan.', specs: 'Fitur dasar dan pengaturan standar; batas akhir mengikuti konfigurasi layanan.' },
  pro: { label: 'Pro', summary: 'Paket lanjutan dengan batas pemakaian lebih tinggi.', specs: 'Fitur Pro dan batas pemakaian lebih tinggi; detail final mengikuti konfigurasi owner.' },
  ultra: { label: 'Ultra', summary: 'Paket tertinggi yang tersedia sesuai kapasitas server.', specs: 'Batas layanan tertinggi; fitur nyata bergantung resource/server yang tersedia.' },
});
const DEFAULT_BASE_25 = Object.freeze({ telegram: { free: 0, standard: 8129, pro: 11129, ultra: 13129 }, whatsapp: { free: 0, standard: 9129, pro: 12129, ultra: 14129 } });
const HOLDING_ORDER = new Set(['menunggu_pembayaran', 'perlu_verifikasi', 'menunggu_owner', 'disetujui_manual', 'aktif_manual']);
const PENDING_TRANSFERS = new Set(['menunggu_persetujuan']);
const DEFAULT_DB = () => ({ version: 1, users: [], orders: [], deposits: [], transfers: [], redeemedVouchers: [], ledger: [], loyaltyEntries: [], auditLog: [], downloadHistory: [] });
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const bool = (value) => /^(1|true|yes|on)$/i.test(String(value || ''));
const clone = (value) => structuredClone(value);

function storeFile(env = process.env) { return path.resolve(env.TELEGRAM_STORE_DATA_PATH || path.join('data', 'telegram-store.json')); }
function storeSettingsFile(env = process.env) { return path.resolve(env.TELEGRAM_STORE_SETTINGS_PATH || path.join('data', 'telegram-store-settings.json')); }
function parseObject(value) { try { const parsed = JSON.parse(String(value || '')); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; } }
function normalizedDb(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Data toko Telegram rusak; pulihkan data/telegram-store.json sebelum melanjutkan.');
  const db = { ...DEFAULT_DB(), ...value };
  for (const key of ['users','orders','deposits','transfers','redeemedVouchers','ledger','loyaltyEntries','auditLog','downloadHistory']) if (!Array.isArray(db[key])) db[key] = [];
  return db;
}
async function isAlive(pid) { if (!Number.isInteger(pid) || pid < 1) return false; try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } }
async function acquireLock(file, timeoutMs = 12000) {
  const lock = `${file}.lock`, deadline = Date.now() + timeoutMs, token = crypto.randomUUID();
  while (Date.now() < deadline) {
    try {
      const handle = await fs.open(lock, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, token, createdAt: Date.now() })); await handle.close();
      return async () => { const data = await readJson(lock); if (data?.token === token) await fs.unlink(lock).catch(() => {}); };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const current = await readJson(lock);
      if (current && !(await isAlive(Number(current.pid))) && Date.now() - Number(current.createdAt || 0) > 1000) await fs.unlink(lock).catch(() => {});
      await delay(20 + Math.floor(Math.random() * 30));
    }
  }
  throw new Error('Data toko sedang dipakai; coba lagi sebentar.');
}
async function readJson(file) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
async function writeAtomic(file, value) {
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try { await fs.writeFile(temp, JSON.stringify(value), { encoding: 'utf8', mode: 0o600, flag: 'wx' }); await fs.rename(temp, file); await fs.chmod(file, 0o600); }
  catch (error) { await fs.unlink(temp).catch(() => {}); throw error; }
}
async function transact(fn, env = process.env) {
  const file = storeFile(env); await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const release = await acquireLock(file);
  try {
    const raw = await readJson(file); const db = raw ? normalizedDb(raw) : DEFAULT_DB();
    const result = await fn(db);
    await writeAtomic(file, db);
    return clone(result);
  } finally { await release(); }
}
async function inspect(fn, env = process.env) {
  const file = storeFile(env); await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const release = await acquireLock(file);
  try { const raw = await readJson(file); return clone(await fn(raw ? normalizedDb(raw) : DEFAULT_DB())); }
  finally { await release(); }
}
function cleanName(value, fallback = 'Teman') { return String(value || fallback).replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 80) || fallback; }
function userById(db, id) { return db.users.find(user => user.id === String(id)); }
function updateUser(db, from, now) {
  const id = String(from?.id || ''); if (!/^\d{1,20}$/.test(id)) throw new Error('ID Telegram tidak valid.');
  let user = userById(db, id);
  if (!user) { user = { id, firstName: cleanName(from?.first_name || from?.firstName), username: cleanName(from?.username || '', ''), firstSeenAt: now, lastSeenAt: now, starts: 0, balanceIDR: 0, loyaltyPoints: 0, flow: null }; db.users.push(user); }
  user.firstName = cleanName(from?.first_name || from?.firstName || user.firstName);
  user.username = cleanName(from?.username || user.username || '', ''); user.lastSeenAt = now;
  return user;
}
function idFor(prefix = 'TDL') { return `${prefix}-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`; }
function eventAlready(db, key, field) { return Boolean(key && db[field].some(item => item.sourceUpdateId === String(key))); }
function byRef(array, ref) { return array.find(item => item.id === String(ref) || item.orderId === String(ref)); }
function countReservedStock(db, plan, tier, now) { return db.orders.filter(order => order.plan === plan && order.tier === tier && HOLDING_ORDER.has(order.status) && (!order.expiresAt || new Date(order.expiresAt).getTime() > now)).length; }
function idr(n) { return `Rp${new Intl.NumberFormat('id-ID').format(Number(n) || 0)}`; }
function recordAudit(db, actor, action, ref, details = {}) { db.auditLog.push({ id: crypto.randomUUID(), actor: String(actor), action, ref: String(ref), createdAt: new Date().toISOString(), ...details }); db.auditLog = db.auditLog.slice(-1000); }
function awardPoint(db, userId, reason, ref) {
  if (db.loyaltyEntries.some(row => row.ref === String(ref) && row.reason === reason)) return false;
  const user = userById(db, userId); if (!user) return false;
  user.loyaltyPoints += 1; db.loyaltyEntries.push({ id: crypto.randomUUID(), userId: user.id, reason, ref: String(ref), createdAt: new Date().toISOString() }); return true;
}
function pushLedger(db, { userId, type, amount, ref, note }) {
  if (db.ledger.some(row => row.ref === String(ref) && row.type === type)) return false;
  db.ledger.push({ id: crypto.randomUUID(), userId: String(userId), type, amountIDR: Number(amount), ref: String(ref), note, createdAt: new Date().toISOString() }); db.ledger = db.ledger.slice(-5000); return true;
}
function numberAmount(value) { if(value===null||value===undefined||(typeof value==='string'&&!value.trim()))return null;const n=Number(value);return Number.isSafeInteger(n)&&n>=0?n:null; }
function exactPrice(env, plan, tier, days) {
  if (tier === 'free') return 0;
  const table = parseObject(env.STORE_DURATION_PRICES_JSON);
  const value = table?.[plan]?.[tier]?.[String(days)];
  return numberAmount(value);
}
function draft25Price(plan, tier) { return DEFAULT_BASE_25?.[plan]?.[tier] ?? null; }
function stockValue(env, plan, tier) {
  const table = parseObject(env.STORE_STOCK_JSON); let value = table?.[plan]?.[tier];
  try {
    const settings = JSON.parse(readFileSync(storeSettingsFile(env), 'utf8'));
    if (!settings || settings.version !== 1 || !settings.stock || typeof settings.stock !== 'object' || Array.isArray(settings.stock)) throw new Error('Format pengaturan stok rusak.');
    if (Object.hasOwn(settings.stock?.[plan] || {}, tier)) value = settings.stock[plan][tier];
  } catch (error) { if (error.code !== 'ENOENT') throw new Error('Pengaturan stok tersimpan rusak; checkout dihentikan sampai owner memperbaiki file data/telegram-store-settings.json.'); }
  return value!==null&&value!==undefined&&!(typeof value==='string'&&!value.trim())&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
}
export async function setStoreStock(plan, tier, quantity, actorId, { env = process.env, now = new Date().toISOString() } = {}) {
  if (String(actorId) !== String(env.OWNER_CHAT_ID || '')) throw new Error('Akses owner ditolak.');
  if (!Object.hasOwn(STORE_PLANS, plan) || !Object.hasOwn(STORE_TIERS, tier)) throw new Error('Jenis bot atau paket tidak valid.');
  const stock = Number(quantity);
  if (!Number.isSafeInteger(stock) || stock < 0 || stock > 100000) throw new Error('Stok harus angka bulat 0–100000.');
  const file = storeSettingsFile(env); await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const release = await acquireLock(file);
  try {
    let settings = await readJson(file);
    if (settings && (settings.version !== 1 || !settings.stock || typeof settings.stock !== 'object' || Array.isArray(settings.stock))) throw new Error('File pengaturan stok rusak; tidak ada perubahan dibuat.');
    settings ||= { version: 1, stock: {}, audit: [] };
    const previous = stockValue(env, plan, tier);
    settings.stock[plan] ||= {}; settings.stock[plan][tier] = stock;
    settings.updatedAt = now; settings.audit = [...(Array.isArray(settings.audit) ? settings.audit : []), { action: 'set_stock', plan, tier, previous, stock, actor: String(actorId), at: now }].slice(-100);
    await writeAtomic(file, settings);
    return { plan, tier, previous, stock };
  } finally { await release(); }
}
function paymentNumber(env, method) { return method === 'DANA' ? String(env.STORE_DANA_PHONE || '').trim() : method === 'GoPay' ? String(env.STORE_GOPAY_PHONE || '').trim() : ''; }
export function getStoreCatalog(env = process.env) {
  return Object.fromEntries(Object.keys(STORE_PLANS).map(plan => [plan, Object.fromEntries(Object.keys(STORE_TIERS).map(tier => [tier, {
    label: STORE_TIERS[tier].label, summary: STORE_TIERS[tier].summary, specs: STORE_TIERS[tier].specs,
    draftPrice25IDR: draft25Price(plan, tier), stock: stockValue(env, plan, tier),
  }]))]));
}
export function getStorePrice({ env = process.env, plan, tier, days }) { return { amount: exactPrice(env, plan, tier, days), draft25: days === 25 ? draft25Price(plan, tier) : null, pricingEnabled: bool(env.STORE_PRICING_ENABLED) }; }
export async function getAvailableStoreStock(plan, tier, { env = process.env, now = Date.now() } = {}) { return inspect(db => { const configured = stockValue(env, plan, tier); return { configured, available: configured === null ? null : Math.max(0, configured - countReservedStock(db, plan, tier, now)) }; }, env); }
export function moneyIDR(amount) { return idr(amount); }
export function getStoreUptime(startedAt = Date.now()) {
  let seconds = Math.max(0, Math.floor((Date.now() - Number(startedAt)) / 1000));
  const days = Math.floor(seconds / 86400); seconds %= 86400; const hours = Math.floor(seconds / 3600); seconds %= 3600; const minutes = Math.floor(seconds / 60); seconds %= 60;
  return [days ? `${days}h` : '', hours ? `${hours}j` : '', minutes ? `${minutes}m` : '', `${seconds}d`].filter(Boolean).join(' ');
}
export async function touchStoreUser(from, { env = process.env, now = new Date().toISOString(), updateId, isStart = false } = {}) {
  return transact(db => { const user = updateUser(db, from, now); if (isStart && String(user.lastStartUpdateId || '') !== String(updateId || '')) { user.starts += 1; user.lastStartUpdateId = String(updateId || ''); } return user; }, env);
}
export async function getStoreUser(userId, { env = process.env } = {}) { return inspect(db => userById(db, userId) || null, env); }
export async function setStoreFlow(userId, flow, { env = process.env } = {}) {
  return transact(db => { const user = userById(db, userId); if (!user) throw new Error('Kirim /start dulu untuk membuka akun.'); user.flow = flow ? clone(flow) : null; return user.flow; }, env);
}
export async function getStoreOrders(userId, { env = process.env } = {}) { return inspect(db => db.orders.filter(order => order.userId === String(userId)).sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0,10), env); }
/**
 * Tambah saldo manual oleh owner (/addsaldo).
 * Aturan: hanya OWNER_CHAT_ID, target harus user yang PERNAH menghubungi bot toko,
 * nominal bulat 1..ADD_SALDO_MAX_IDR (default Rp1.000.000), dicatat ke ledger + auditLog.
 * Saldo hasil ini tetap tunduk pada aturan hold saat checkout (menunggu_owner/pending transfer).
 */
export async function addStoreBalance(userId, amountIDR, actorId, { env = process.env, reason = '', now = new Date().toISOString() } = {}) {
  const ownerId = String(env.OWNER_CHAT_ID || '');
  if (!ownerId || String(actorId) !== ownerId) throw new Error('Akses owner ditolak.');
  const target = String(userId || '').trim();
  if (!/^\d{3,20}$/.test(target)) throw new Error('ID Telegram harus angka, contoh: /addsaldo 123456789 50000.');
  const amount = Number(amountIDR);
  const max = Number(env.ADD_SALDO_MAX_IDR || 1000000);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Nominal harus angka bulat positif (Rupiah, tanpa titik/pemisah).');
  if (amount > max) throw new Error(`Nominal maksimal per perintah ${idr(max)}. Ulas ulang nilainya, jangan dipecah diam-diam.`);
  const note = String(reason || 'Tambah saldo oleh owner').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120) || 'Tambah saldo oleh owner';
  return transact(db => {
    const user = userById(db, target);
    if (!user) throw new Error('User ID belum pernah menghubungi bot toko. Suruh user kirim /start dulu, lalu ulangi.');
    const previous = Number(user.balanceIDR) || 0;
    const balance = previous + amount;
    if (!Number.isSafeInteger(balance)) throw new Error('Hasil saldo di luar batas aman; tidak ada perubahan dibuat.');
    const ref = `manual-${crypto.randomUUID()}`;
    user.balanceIDR = balance;
    user.updatedAt = now;
    pushLedger(db, { userId: user.id, type: 'admin_credit', amount, ref, note: `${note} (owner ${ownerId})` });
    recordAudit(db, ownerId, 'add_saldo', user.id, { amountIDR: amount, previous, balance, note });
    return { userId: user.id, previous, added: amount, balance, ref, note };
  }, env);
}

export async function getStoreBalance(userId, { env = process.env } = {}) {
  return inspect(db => { const user = userById(db,userId); if (!user) return null; const heldOrders = db.orders.filter(o => o.userId === user.id && o.paymentMethod === 'Saldo' && ['menunggu_owner'].includes(o.status)).reduce((n,o)=>n+o.priceIDR,0); const heldTransfers = db.transfers.filter(t=>t.senderId===user.id&&PENDING_TRANSFERS.has(t.status)).reduce((n,t)=>n+t.amountIDR,0); return { balanceIDR:user.balanceIDR, availableIDR:Math.max(0,user.balanceIDR-heldOrders-heldTransfers), heldIDR:heldOrders+heldTransfers, loyaltyPoints:user.loyaltyPoints }; }, env);
}
export async function createStoreOrder(input) {
  const { userId, plan, tier, days, paymentMethod, updateId, env = process.env, now = new Date().toISOString() } = input;
  if (!Object.hasOwn(STORE_PLANS, plan) || !Object.hasOwn(STORE_TIERS, tier) || !STORE_DURATIONS.includes(Number(days))) throw new Error('Jenis bot, paket, atau durasi tidak valid.');
  const price = exactPrice(env, plan, tier, Number(days));
  if (price === null) throw new Error('Harga untuk durasi ini belum diatur. Pembayaran belum bisa dibuat.');
  if (tier !== 'free' && !bool(env.STORE_PRICING_ENABLED)) throw new Error('Checkout belum dibuka. Owner perlu mengunci harga di environment server. Jangan transfer dulu.');
  if (price > 0 && !['DANA','GoPay','Saldo'].includes(paymentMethod)) throw new Error('Pilih DANA, GoPay, atau saldo akun.');
  if (price > 0 && paymentMethod !== 'Saldo' && !paymentNumber(env, paymentMethod)) throw new Error(`Nomor tujuan ${paymentMethod} belum diatur. Jangan transfer dulu.`);
  return transact(db => {
    const user = userById(db,userId); if (!user) throw new Error('Kirim /start dulu untuk membuka akun.');
    const dup = db.orders.find(o => o.sourceUpdateId === String(updateId || '')); if (dup) return { order: dup, duplicate: true };
    const stock = stockValue(env, plan, tier); if (stock === null) throw new Error('Stok paket ini belum diatur oleh owner. Belum ada pesanan atau pembayaran dibuat.');
    const reserved = countReservedStock(db, plan, tier, Date.parse(now)); if (reserved >= stock) throw new Error(`Stok ${STORE_TIERS[tier].label} sedang habis (${Math.max(0,stock-reserved)} tersedia). Jangan transfer.`);
    const method = price === 0 ? 'Gratis' : paymentMethod;
    const heldOrder = db.orders.filter(o=>o.userId===user.id&&o.paymentMethod==='Saldo'&&o.status==='menunggu_owner').reduce((n,o)=>n+o.priceIDR,0);
    const heldTransfer = db.transfers.filter(t=>t.senderId===user.id&&PENDING_TRANSFERS.has(t.status)).reduce((n,t)=>n+t.amountIDR,0);
    if (method === 'Saldo' && user.balanceIDR - heldOrder - heldTransfer < price) throw new Error(`Saldo tersedia ${idr(Math.max(0,user.balanceIDR-heldOrder-heldTransfer))}, belum cukup untuk ${idr(price)}.`);
    const id = idFor('TDL');
    const order = { id, userId: user.id, plan, tier, days: Number(days), priceIDR: price, paymentMethod: method, paymentDestination: method === 'Gratis' || method === 'Saldo' ? '' : paymentNumber(env,method), status: method === 'Gratis' || method === 'Saldo' ? 'menunggu_owner' : 'menunggu_pembayaran', createdAt: now, updatedAt: now, sourceUpdateId: String(updateId || ''), paidClaimAt: null, verifiedAt: null, activatedAt: null, loyaltyAwarded: false };
    db.orders.push(order); recordAudit(db,user.id,'create_order',id,{plan,tier,days:Number(days),priceIDR:price,paymentMethod:method}); return { order, duplicate:false };
  }, env);
}
export async function claimStoreOrderPayment(orderId, userId, updateId, { env = process.env, now = new Date().toISOString() } = {}) {
  return transact(db => {
    const order = byRef(db.orders,orderId); if (!order || order.userId !== String(userId)) throw new Error('Pesanan tidak ditemukan.');
    if (order.status === 'perlu_verifikasi') return { order, changed:false };
    if (order.status !== 'menunggu_pembayaran') throw new Error('Pesanan ini tidak sedang menunggu pembayaran.');
    order.status='perlu_verifikasi'; order.paidClaimAt=now; order.updatedAt=now; order.claimUpdateId=String(updateId||''); const user=userById(db,userId); if(user)user.flow={type:'payment-proof',entity:'order',entityId:order.id}; recordAudit(db,userId,'payment_claimed',order.id,{priceIDR:order.priceIDR}); return { order, changed:true };
  },env);
}
export async function createStoreDeposit({ userId, amountIDR, paymentMethod, updateId, env = process.env, now = new Date().toISOString() }) {
  const amount = numberAmount(amountIDR); if (!amount || amount < 1000 || amount > 10000000) throw new Error('Nominal deposit harus Rp1.000 sampai Rp10.000.000.');
  if (!['DANA','GoPay'].includes(paymentMethod) || !paymentNumber(env,paymentMethod)) throw new Error(`Tujuan pembayaran ${paymentMethod || ''} belum diatur. Jangan transfer dulu.`);
  if (!bool(env.STORE_PRICING_ENABLED)) throw new Error('Fitur deposit belum dibuka. Owner perlu mengunci konfigurasi pembayaran dahulu.');
  return transact(db=>{
    const user=userById(db,userId); if(!user)throw new Error('Kirim /start dulu.');
    const dup=db.deposits.find(d=>d.sourceUpdateId===String(updateId||'')); if(dup)return{deposit:dup,duplicate:true};
    const id=idFor('DEP'); const deposit={id,userId:user.id,amountIDR:amount,paymentMethod,paymentDestination:paymentNumber(env,paymentMethod),status:'menunggu_pembayaran',createdAt:now,updatedAt:now,sourceUpdateId:String(updateId||''),paidClaimAt:null,verifiedAt:null};
    db.deposits.push(deposit);recordAudit(db,user.id,'create_deposit',id,{amountIDR:amount,paymentMethod});return{deposit,duplicate:false};
  },env);
}
export async function claimStoreDepositPayment(depositId,userId,updateId,{env=process.env,now=new Date().toISOString()}={}){
  return transact(db=>{const d=byRef(db.deposits,depositId);if(!d||d.userId!==String(userId))throw new Error('Permintaan deposit tidak ditemukan.');if(d.status==='perlu_verifikasi')return{deposit:d,changed:false};if(d.status!=='menunggu_pembayaran')throw new Error('Deposit tidak sedang menunggu pembayaran.');d.status='perlu_verifikasi';d.paidClaimAt=now;d.updatedAt=now;d.claimUpdateId=String(updateId||'');const user=userById(db,userId);if(user)user.flow={type:'payment-proof',entity:'deposit',entityId:d.id};recordAudit(db,userId,'deposit_claimed',d.id,{amountIDR:d.amountIDR});return{deposit:d,changed:true};},env);
}
export async function attachStorePaymentProof({userId, updateId, messageId, fileId, mediaType, fileSize, env=process.env, now=new Date().toISOString()}){
  if(!String(fileId||'')||!Number.isSafeInteger(Number(messageId))||Number(messageId)<1)throw new Error('Bukti pembayaran tidak terbaca.');
  if(Number(fileSize||0)>10*1024*1024)throw new Error('Bukti terlalu besar. Batasnya 10 MB.');
  if(!['photo','document'].includes(mediaType))throw new Error('Kirim screenshot foto atau dokumen PDF/gambar saja.');
  return transact(db=>{const user=userById(db,userId);if(!user||user.flow?.type!=='payment-proof')throw new Error('Tekan “Sudah bayar” pada order/deposit dulu sebelum mengirim bukti.');if(db.orders.some(o=>o.proof?.sourceUpdateId===String(updateId||''))||db.deposits.some(d=>d.proof?.sourceUpdateId===String(updateId||'')))return{duplicate:true,entityId:user.flow.entityId,entity:user.flow.entity};const arr=user.flow.entity==='order'?db.orders:db.deposits;const entry=byRef(arr,user.flow.entityId);if(!entry||entry.userId!==user.id||entry.status!=='perlu_verifikasi')throw new Error('Transaksi tidak lagi menunggu bukti.');const entity=user.flow.entity;entry.proof={fileId:String(fileId),messageId:Number(messageId),chatId:user.id,mediaType,fileSize:Number(fileSize)||0,createdAt:now,sourceUpdateId:String(updateId||'')};entry.updatedAt=now;user.flow=null;recordAudit(db,user.id,'payment_proof_attached',entry.id,{mediaType,fileSize:Number(fileSize)||0});return{duplicate:false,entityId:entry.id,entity,proof:entry.proof};},env);
}
export async function createStoreTransfer({ senderId, receiverId, amountIDR, updateId, env=process.env, now=new Date().toISOString() }){
  const amount=numberAmount(amountIDR);if(!/^\d{1,20}$/.test(String(receiverId))||!amount||amount<1000)throw new Error('ID penerima harus angka Telegram yang valid dan nominal minimal Rp1.000.');
  return transact(db=>{const sender=userById(db,senderId),receiver=userById(db,receiverId);if(!sender||!receiver)throw new Error('Penerima harus pernah membuka bot dengan /start terlebih dahulu.');if(sender.id===receiver.id)throw new Error('Saldo tidak bisa ditransfer ke akun sendiri.');const dup=db.transfers.find(t=>t.sourceUpdateId===String(updateId||''));if(dup)return{transfer:dup,duplicate:true};const held=db.transfers.filter(t=>t.senderId===sender.id&&PENDING_TRANSFERS.has(t.status)).reduce((n,t)=>n+t.amountIDR,0);const heldOrders=db.orders.filter(o=>o.userId===sender.id&&o.paymentMethod==='Saldo'&&o.status==='menunggu_owner').reduce((n,o)=>n+o.priceIDR,0);if(sender.balanceIDR-held-heldOrders<amount)throw new Error(`Saldo tersedia ${idr(Math.max(0,sender.balanceIDR-held-heldOrders))}; tidak cukup untuk transfer ${idr(amount)}.`);const id=idFor('TRF');const transfer={id,senderId:sender.id,receiverId:receiver.id,amountIDR:amount,status:'menunggu_persetujuan',createdAt:now,updatedAt:now,sourceUpdateId:String(updateId||'')};db.transfers.push(transfer);recordAudit(db,sender.id,'create_transfer',id,{receiverId:receiver.id,amountIDR:amount});return{transfer,duplicate:false};},env);
}
export async function redeemStoreVoucher({userId,code,updateId,env=process.env,now=new Date().toISOString()}){
  const safeCode=String(code||'').trim().toUpperCase();if(!/^[A-Z0-9_-]{4,40}$/.test(safeCode))throw new Error('Format kode redeem tidak valid.');
  const rules=parseObject(env.STORE_REDEEM_CODES_JSON);const rule=rules[safeCode];if(!rule||typeof rule!=='object')throw new Error('Kode tidak valid atau sudah tidak tersedia.');const amount=numberAmount(rule.amountIDR);const maxUses=Number.isSafeInteger(Number(rule.maxUses))?Math.max(1,Number(rule.maxUses)):1;if(!amount||amount<1)return {ok:false,error:'Konfigurasi kode belum valid.'};
  return transact(db=>{const user=userById(db,userId);if(!user)throw new Error('Kirim /start dulu.');const dup=db.redeemedVouchers.find(v=>v.sourceUpdateId===String(updateId||''));if(dup)return{ok:true,duplicate:true,amountIDR:dup.amountIDR};if(db.redeemedVouchers.filter(v=>v.code===safeCode).length>=maxUses)throw new Error('Kode ini sudah mencapai batas penggunaan.');if(db.redeemedVouchers.some(v=>v.code===safeCode&&v.userId===user.id))throw new Error('Kode ini sudah pernah digunakan akunmu.');const id=idFor('RDM');user.balanceIDR+=amount;db.redeemedVouchers.push({id,code:safeCode,userId:user.id,amountIDR:amount,createdAt:now,sourceUpdateId:String(updateId||'')});pushLedger(db,{userId:user.id,type:'redeem_credit',amount,ref:id,note:'Voucher redeemed'});recordAudit(db,user.id,'redeem_voucher',id,{amountIDR:amount});return{ok:true,duplicate:false,amountIDR:amount,balanceIDR:user.balanceIDR};},env);
}
export async function adminStoreLists({env=process.env,limit=12}={}){
 return inspect(db=>({orders:db.orders.filter(o=>['menunggu_pembayaran','perlu_verifikasi','menunggu_owner','disetujui_manual'].includes(o.status)).slice(-limit).reverse(),deposits:db.deposits.filter(d=>['menunggu_pembayaran','perlu_verifikasi'].includes(d.status)).slice(-limit).reverse(),transfers:db.transfers.filter(t=>PENDING_TRANSFERS.has(t.status)).slice(-limit).reverse(),capacity:db.orders.filter(o=>o.status==='aktif_manual').length}),env);
}
export async function reviewStoreOrder(orderId, action, actorId, {env=process.env,now=new Date().toISOString()}={}){
 if(String(actorId)!==String(env.OWNER_CHAT_ID||''))throw new Error('Akses owner ditolak.');
 return transact(db=>{const order=byRef(db.orders,orderId);if(!order)throw new Error('Pesanan tidak ditemukan.');
   if(action==='approve'){
     if(order.status==='disetujui_manual'||order.status==='aktif_manual')return{order,changed:false};
     if(!['perlu_verifikasi','menunggu_owner'].includes(order.status))throw new Error('Pesanan harus diklaim sudah bayar, atau pesanan gratis/saldo yang menunggu owner.');
     if(order.paymentMethod==='Saldo'){const user=userById(db,order.userId);if(!user||user.balanceIDR<order.priceIDR)throw new Error('Saldo akun berubah; order saldo tidak dapat disetujui.');user.balanceIDR-=order.priceIDR;pushLedger(db,{userId:user.id,type:'purchase_debit',amount:-order.priceIDR,ref:order.id,note:'Order paid from balance'});}
     order.status='disetujui_manual';order.verifiedAt=now;order.updatedAt=now;recordAudit(db,actorId,'approve_order',order.id,{userId:order.userId,priceIDR:order.priceIDR});return{order,changed:true};
   }
   if(action==='activate'){
     if(order.status==='aktif_manual')return{order,changed:false};if(order.status!=='disetujui_manual')throw new Error('Verifikasi pembayaran harus disetujui sebelum aktivasi.');
     order.status='aktif_manual';order.activatedAt=now;order.updatedAt=now;order.loyaltyAwarded=awardPoint(db,order.userId,'completed_purchase',order.id);recordAudit(db,actorId,'activate_order',order.id,{userId:order.userId,loyaltyAwarded:order.loyaltyAwarded});return{order,changed:true};
   }
   if(action==='reject'){
     if(['ditolak','kedaluwarsa'].includes(order.status))return{order,changed:false};if(!['menunggu_pembayaran','perlu_verifikasi','menunggu_owner','disetujui_manual'].includes(order.status))throw new Error('Status pesanan ini tidak dapat ditolak.');
     if(order.status==='disetujui_manual')throw new Error('Order sudah disetujui. Jika perlu pembatalan/refund, owner harus menanganinya secara terpisah.');
     order.status='ditolak';order.updatedAt=now;recordAudit(db,actorId,'reject_order',order.id,{userId:order.userId});return{order,changed:true};
   }
   throw new Error('Aksi pesanan tidak valid.');
 },env);
}
export async function reviewStoreDeposit(depositId, action, actorId, {env=process.env,now=new Date().toISOString()}={}){
 if(String(actorId)!==String(env.OWNER_CHAT_ID||''))throw new Error('Akses owner ditolak.');
 return transact(db=>{const d=byRef(db.deposits,depositId);if(!d)throw new Error('Deposit tidak ditemukan.');if(action==='approve'){if(d.status==='disetujui_manual')return{deposit:d,changed:false};if(d.status!=='perlu_verifikasi')throw new Error('Deposit harus diklaim sudah bayar sebelum disetujui.');const user=userById(db,d.userId);user.balanceIDR+=d.amountIDR;d.status='disetujui_manual';d.verifiedAt=now;d.updatedAt=now;d.loyaltyAwarded=awardPoint(db,d.userId,'verified_deposit',d.id);pushLedger(db,{userId:d.userId,type:'deposit_credit',amount:d.amountIDR,ref:d.id,note:'Owner verified deposit'});recordAudit(db,actorId,'approve_deposit',d.id,{userId:d.userId,amountIDR:d.amountIDR,loyaltyAwarded:d.loyaltyAwarded});return{deposit:d,changed:true};}if(action==='reject'){if(d.status==='ditolak')return{deposit:d,changed:false};if(!['menunggu_pembayaran','perlu_verifikasi'].includes(d.status))throw new Error('Status deposit tidak dapat ditolak.');d.status='ditolak';d.updatedAt=now;recordAudit(db,actorId,'reject_deposit',d.id,{userId:d.userId});return{deposit:d,changed:true};}throw new Error('Aksi deposit tidak valid.');},env);
}
export async function reviewStoreTransfer(transferId, action, actorId, {env=process.env,now=new Date().toISOString()}={}){
 if(String(actorId)!==String(env.OWNER_CHAT_ID||''))throw new Error('Akses owner ditolak.');
 return transact(db=>{const t=byRef(db.transfers,transferId);if(!t)throw new Error('Transfer tidak ditemukan.');if(action==='approve'){if(t.status==='disetujui_manual')return{transfer:t,changed:false};if(t.status!=='menunggu_persetujuan')throw new Error('Transfer tidak menunggu persetujuan.');const sender=userById(db,t.senderId),receiver=userById(db,t.receiverId);const otherHolds=db.transfers.filter(x=>x.senderId===sender.id&&x.id!==t.id&&PENDING_TRANSFERS.has(x.status)).reduce((n,x)=>n+x.amountIDR,0);if(sender.balanceIDR-otherHolds<t.amountIDR)throw new Error('Saldo tersedia tidak cukup; transfer dibatalkan.');sender.balanceIDR-=t.amountIDR;receiver.balanceIDR+=t.amountIDR;t.status='disetujui_manual';t.updatedAt=now;pushLedger(db,{userId:sender.id,type:'transfer_debit',amount:-t.amountIDR,ref:t.id,note:`Transfer ke ${receiver.id}`});pushLedger(db,{userId:receiver.id,type:'transfer_credit',amount:t.amountIDR,ref:t.id,note:`Transfer dari ${sender.id}`});recordAudit(db,actorId,'approve_transfer',t.id,{senderId:sender.id,receiverId:receiver.id,amountIDR:t.amountIDR});return{transfer:t,changed:true};}if(action==='reject'){if(t.status==='ditolak')return{transfer:t,changed:false};if(t.status!=='menunggu_persetujuan')throw new Error('Transfer tidak menunggu persetujuan.');t.status='ditolak';t.updatedAt=now;recordAudit(db,actorId,'reject_transfer',t.id,{senderId:t.senderId,receiverId:t.receiverId,amountIDR:t.amountIDR});return{transfer:t,changed:true};}throw new Error('Aksi transfer tidak valid.');},env);
}
export async function storeOrderInfo(orderId,{env=process.env}={}){return inspect(db=>byRef(db.orders,orderId)||byRef(db.deposits,orderId)||byRef(db.transfers,orderId)||null,env);}
export function getStorePaymentDestination(env, method) { return paymentNumber(env,method); }
export function getStoreSupport(env=process.env){return {name:String(env.STORE_SUPPORT_NAME||'Support'),username:String(env.STORE_SUPPORT_TELEGRAM_USERNAME||'').replace(/^@/,''),phone:String(env.SUPPORT_PHONE||'').trim()};}
export function getStoreUptimeText(startedAt=Date.now()){return getStoreUptime(startedAt);}

/* ── Riwayat unduhan + pembersihan file (hemat storage server) ──────────────
   Catatan: hanya entri milik user yang minta, dan hanya file di dalam folder
   unduhan yang boleh dihapus. Folder data/ (sesi/pairing/DB) tidak pernah disentuh. */
const DOWNLOAD_HISTORY_LIMIT = 500;
function cleanSourceLabel(value) {
  let url = null;
  try { url = new URL(String(value || '')); } catch { return ''; }
  if (!/^https?:$/.test(url.protocol)) return '';
  const keep = url.searchParams.get('v') || url.searchParams.get('id') || url.searchParams.get('si');
  return `${url.hostname}${url.pathname}${keep ? `?${url.searchParams.get('v') ? 'v' : 'id'}=${keep}` : ''}`.slice(0, 200);
}
function safeStoredPath(value, downloadRoot) {
  const root = path.resolve(downloadRoot || path.join('data', 'downloads'));
  const target = path.resolve(String(value || ''));
  return target !== root && target.startsWith(`${root}${path.sep}`) ? target : '';
}
export async function recordDownloadHistory(userId, entries, { env = process.env, now = new Date().toISOString() } = {}) {
  const id = String(userId || '');
  if (!/^\d{1,20}$/.test(id)) throw new Error('ID Telegram tidak valid.');
  const downloadRoot = path.resolve(env.DOWNLOAD_ROOT_DIR || path.join('data', 'downloads'));
  const rows = Array.isArray(entries) ? entries : [entries];
  return transact(db => {
    const added = [];
    for (const row of rows) {
      const kind = ['mp4', 'mp3', 'lirik'].includes(row?.kind) ? row.kind : 'file';
      const sizeBytes = Number.isFinite(Number(row?.sizeBytes)) && Number(row.sizeBytes) > 0 ? Math.round(Number(row.sizeBytes)) : 0;
      const stored = safeStoredPath(row?.path, downloadRoot);
      const entry = {
        id: crypto.randomUUID(),
        userId: id,
        createdAt: now,
        kind,
        status: ['stored', 'failed', 'sent'].includes(row?.status) ? row.status : 'sent',
        sizeBytes,
        title: cleanName(row?.title || '', '').slice(0, 120),
        source: cleanSourceLabel(row?.source),
        path: row?.status === 'failed' ? '' : stored,
      };
      db.downloadHistory.push(entry);
      added.push(entry);
    }
    db.downloadHistory = db.downloadHistory.slice(-DOWNLOAD_HISTORY_LIMIT);
    return { added: added.length, entries: added };
  }, env);
}
export async function listDownloadHistory(userId, { env = process.env, limit = 10 } = {}) {
  const rows = await inspect(db => db.downloadHistory.filter(row => row.userId === String(userId)), env);
  const latest = rows.slice(-Math.max(1, Math.min(50, Number(limit) || 10)));
  const storedBytes = rows.filter(row => row.path && !row.deletedAt).reduce((sum, row) => sum + (Number(row.sizeBytes) || 0), 0);
  return { total: rows.length, entries: latest, storedBytes, storedCount: rows.filter(row => row.path && !row.deletedAt).length };
}
/**
 * Hapus riwayat milik user + file fisik permanen.
 * mode: 'all' (semua milik user) | { numbers:[1,2] } berdasar nomor tampilan listDownloadHistory terbaru.
 */
export async function deleteDownloadHistory(userId, mode = 'all', { env = process.env, removeFile = async () => ({ removed: false, freedBytes: 0 }), now = new Date().toISOString() } = {}) {
  const id = String(userId || '');
  if (!/^\d{1,20}$/.test(id)) throw new Error('ID Telegram tidak valid.');
  const numbers = mode === 'all' ? null : (Array.isArray(mode?.numbers) ? mode.numbers.map(Number).filter(Number.isFinite) : null);
  if (mode !== 'all' && !numbers?.length) throw new Error('Nomor riwayat tidak valid. Contoh: .hapus 2 atau .hapussemua');
  return transact(async db => {
    const mine = db.downloadHistory.filter(row => row.userId === id);
    if (!mine.length) return { removedEntries: 0, filesDeleted: 0, freedBytes: 0, missingFiles: 0, note: 'Riwayat kamu sudah kosong.' };
    const ordered = mine.map((row, index) => ({ row, number: index + 1 }));
    const picked = numbers ? ordered.filter(({ number }) => numbers.includes(number)) : ordered;
    if (!picked.length) return { removedEntries: 0, filesDeleted: 0, freedBytes: 0, missingFiles: 0, note: 'Nomor itu tidak ada di riwayat kamu.' };
    let freedBytes = 0, filesDeleted = 0, missingFiles = 0, failures = 0;
    for (const { row } of picked) {
      if (row.path) {
        try {
          const result = await removeFile(row.path);
          if (result?.removed) { freedBytes += Number(result.freedBytes) || 0; filesDeleted += 1; } else missingFiles += 1;
        } catch { failures += 1; }
      }
    }
    const ids = new Set(picked.map(({ row }) => row.id));
    db.downloadHistory = db.downloadHistory.filter(row => !ids.has(row.id));
    recordAudit(db, id, 'delete_download_history', `count:${ids.size}`, {
      entries: ids.size, filesDeleted, freedBytes,
      scope: numbers ? `nomor ${numbers.join(',')}` : 'semua riwayat milik user',
    });
    return {
      removedEntries: ids.size, filesDeleted, freedBytes, missingFiles, failed: failures,
      scope: numbers ? `nomor ${numbers.join(',')}` : 'semua riwayat milik kamu',
      remaining: db.downloadHistory.filter(row => row.userId === id).length, at: now,
    };
  }, env);
}
/** Beres berantakan: file di folder unduhan yang tidak lagi tercatat di riwayat (sisa crash/restart). */
export async function sweepDownloadFiles({ env = process.env, downloadRoot, listFiles = async () => [], maxAgeMs = 24 * 60 * 60 * 1000, removeFile = async () => ({ removed: false, freedBytes: 0 }), now = Date.now() } = {}) {
  const root = path.resolve(downloadRoot || env?.DOWNLOAD_ROOT_DIR || path.join('data', 'downloads'));
  const tracked = new Set((await inspect(db => db.downloadHistory.map(row => row.path).filter(Boolean), env)).map(file => path.resolve(file)));
  let removedCount = 0, freedBytes = 0, keptTracked = 0, keptYoung = 0;
  for (const item of await listFiles(root)) {
    const target = path.resolve(typeof item === 'string' ? item : String(item?.path || ''));
    if (!safeStoredPath(target, root)) continue;
    if (tracked.has(target)) { keptTracked += 1; continue; }
    const ageMs = Number(typeof item === 'object' ? item?.mtimeMs : NaN);
    if (Number.isFinite(ageMs) && now - ageMs < maxAgeMs) { keptYoung += 1; continue; }
    const result = await removeFile(target).catch(() => null);
    if (result?.removed) { removedCount += 1; freedBytes += Number(result.freedBytes) || 0; }
  }
  return { removedCount, freedBytes, keptTracked, keptYoung };
}
