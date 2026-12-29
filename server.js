import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import multer from 'multer';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const MAX_UPLOAD = 1024 * 1024;
const PLAN_PRICE = Object.freeze({ whatsapp: 6000, telegram: 5000 });
const TIER_ADDON = Object.freeze({ free: 0, standard: 3000, pro: 6000, ultra: 8000 });
const TIER_LABEL = Object.freeze({ free: 'Free', standard: 'Standard', pro: 'Pro', ultra: 'Ultra' });
const SERVICE_FEE = 129;
const PLAN_LABEL = Object.freeze({ whatsapp: 'Bot WhatsApp', telegram: 'Bot Telegram' });
const WALLET_LABEL = Object.freeze({ DANA: 'DANA', GoPay: 'GoPay' });
const ORDER_STATUSES = Object.freeze({
  menunggu_transfer: 'Menunggu transfer',
  perlu_verifikasi: 'Menunggu verifikasi manual',
  disetujui_manual: 'Disetujui owner secara manual',
  ditolak: 'Ditolak',
  diproses_manual: 'Diproses manual',
  selesai_manual: 'Selesai manual',
});
const MIME_EXT = Object.freeze({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' });

function digest(value) { return crypto.createHash('sha256').update(String(value)).digest(); }
function tokenHash(value) { return digest(value).toString('hex'); }
function safeEqual(left, right) {
  const a = Buffer.isBuffer(left) ? left : Buffer.from(String(left));
  const b = Buffer.isBuffer(right) ? right : Buffer.from(String(right));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function validImage(buffer, mime) {
  if (!Buffer.isBuffer(buffer)) return false;
  if (mime === 'image/jpeg') return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mime === 'image/png') return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/webp') return buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  return false;
}
function bearer(req) {
  const value = req.get('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(value);
  return match?.[1] || '';
}
function cookieValue(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return ''; }
  }
  return '';
}
function newDb(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { conversations: [], orders: [], attachments: [] };
  return {
    conversations: Array.isArray(value.conversations) ? value.conversations : [],
    orders: Array.isArray(value.orders) ? value.orders : [],
    attachments: Array.isArray(value.attachments) ? value.attachments : [],
  };
}
function rateLimit({ windowMs, max }) {
  const buckets = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    let entry = buckets.get(key);
    if (!entry || entry.until <= now) entry = { count: 0, until: now + windowMs };
    entry.count += 1; buckets.set(key, entry);
    if (buckets.size > 5000) {
      for (const [ip, item] of buckets) if (item.until <= now) buckets.delete(ip);
    }
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) return res.status(429).json({ error: 'Terlalu banyak permintaan. Coba lagi nanti.' });
    return next();
  };
}
function publicMessage(message) {
  return {
    id: message.id,
    sender: message.sender,
    text: message.text,
    attachmentId: message.attachmentId || null,
    createdAt: message.createdAt,
  };
}

function secureCookiesDefault() {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

export async function createApp({ dataDir = path.join(ROOT, 'data'), ownerPassword = process.env.OWNER_PASSWORD || '', secureCookies = secureCookiesDefault(), webOrigins = process.env.WEB_ORIGINS || '' } = {}) {
  const storePath = path.join(dataDir, 'store.json');
  const uploadDir = path.join(dataDir, 'uploads');
  await fs.mkdir(uploadDir, { recursive: true, mode: 0o700 });
  let db = { conversations: [], orders: [], attachments: [] };
  try { db = newDb(JSON.parse(await fs.readFile(storePath, 'utf8'))); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('Data store tidak dapat dibaca; perbaiki/restore data/store.json sebelum menyalakan server.'); }

  let writeChain = Promise.resolve();
  const sessions = new Map();
  function save() {
    const snapshot = JSON.stringify(db);
    writeChain = writeChain.then(async () => {
      await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
      const temp = path.join(dataDir, `store.${process.pid}.${crypto.randomUUID()}.tmp`);
      try {
        await fs.writeFile(temp, snapshot, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        await fs.rename(temp, storePath);
        await fs.chmod(storePath, 0o600);
      } catch (error) { await fs.unlink(temp).catch(() => {}); throw error; }
    });
    return writeChain;
  }
  const allowedWebOrigins = new Set(String(webOrigins).split(',').map((value) => value.trim()).filter(Boolean).map((value) => { try { const url = new URL(value); if (url.origin !== value || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)))) throw new Error(); return url.origin; } catch { throw new Error('WEB_ORIGINS harus berupa daftar origin HTTPS yang valid (localhost boleh HTTP saat dev).'); } }));
  const app = express();
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: { directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'", ...allowedWebOrigins], fontSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"],
      formAction: ["'self'"], frameAncestors: ["'none'"],
    } },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  }));
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && allowedWebOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') return res.status(204).end();
    } else if (req.method === 'OPTIONS') return res.status(403).end();
    return next();
  });
  app.use(express.json({ limit: '20kb', strict: true }));
  app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 8 });
  const createLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 12 });
  const messageLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 40 });
  const orderLimit = rateLimit({ windowMs: 24 * 60 * 60 * 1000, max: 12 });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD, files: 1, fields: 8, parts: 10 },
    fileFilter(req, file, callback) {
      if (!Object.hasOwn(MIME_EXT, file.mimetype)) return callback(new Error('Format gambar harus JPEG, PNG, atau WebP.'));
      return callback(null, true);
    },
  });

  function findConversation(id) { return db.conversations.find((conversation) => conversation.id === id); }
  function validConversationToken(req, conversation) {
    const supplied = bearer(req);
    return Boolean(supplied && conversation && safeEqual(tokenHash(supplied), conversation.tokenHash));
  }
  function requireConversation(req, res, next) {
    const conversation = findConversation(req.params.id);
    if (!conversation || !validConversationToken(req, conversation)) return res.status(404).json({ error: 'Percakapan tidak ditemukan atau token akses tidak valid.' });
    req.conversation = conversation;
    return next();
  }
  function ownerSession(req) {
    const id = cookieValue(req, 'nila_owner');
    const session = id && sessions.get(id);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) { sessions.delete(id); return null; }
    return { id, session };
  }
  function requireOwner(req, res, next) {
    if (!ownerSession(req)) return res.status(401).json({ error: 'Login owner diperlukan.' });
    return next();
  }
  function requireOwnerMutation(req, res, next) {
    if (req.get('x-nila-request') !== 'owner') return res.status(403).json({ error: 'Permintaan tidak lolos pemeriksaan keamanan.' });
    return next();
  }
  async function saveAttachment(file, conversationId) {
    if (!file) return null;
    if (!validImage(file.buffer, file.mimetype)) throw Object.assign(new Error('Isi file tidak cocok dengan format JPEG, PNG, atau WebP.'), { status: 400 });
    const id = crypto.randomUUID();
    const filename = `${id}${MIME_EXT[file.mimetype]}`;
    await fs.writeFile(path.join(uploadDir, filename), file.buffer, { flag: 'wx', mode: 0o600 });
    const attachment = { id, filename, mime: file.mimetype, size: file.size, conversationId, createdAt: new Date().toISOString() };
    db.attachments.push(attachment);
    return attachment;
  }
  function removeCookie(res) {
    res.setHeader('Set-Cookie', `nila_owner=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0${secureCookies ? '; Secure' : ''}`);
  }

  app.get('/api/health', (req, res) => res.json({ ok: true, service: 'toko-digital-lina', time: new Date().toISOString() }));
  app.get('/', (req, res) => res.sendFile(path.join(ROOT, 'index.html')));
  app.get('/owner', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'owner.html')));
  app.use('/assets', express.static(PUBLIC_DIR, { dotfiles: 'deny', index: false, fallthrough: false, maxAge: 0 }));

  app.post('/api/conversations', createLimit, async (req, res) => {
    const id = crypto.randomUUID();
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date().toISOString();
    const conversation = { id, tokenHash: tokenHash(token), createdAt: now, updatedAt: now, status: 'open', messages: [] };
    db.conversations.push(conversation);
    await save();
    return res.status(201).json({ id, token, createdAt: now });
  });
  app.get('/api/conversations/:id/messages', requireConversation, (req, res) => res.json({ messages: req.conversation.messages.map(publicMessage) }));
  app.post('/api/conversations/:id/messages', requireConversation, messageLimit, async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 1200) return res.status(400).json({ error: 'Pesan harus berisi 1–1.200 karakter.' });
    const message = { id: crypto.randomUUID(), sender: 'customer', text, attachmentId: null, createdAt: new Date().toISOString() };
    req.conversation.messages.push(message); req.conversation.updatedAt = message.createdAt;
    await save();
    return res.status(201).json({ message: publicMessage(message) });
  });
  app.get('/api/conversations/:id/orders', requireConversation, (req, res) => {
    const orders = db.orders.filter((order) => order.conversationId === req.conversation.id).map((order) => ({
      id: order.id, plan: order.plan, tier: order.tier || 'free', days: order.days, wallet: order.wallet, priceIDR: order.priceIDR, status: order.status, createdAt: order.createdAt,
    }));
    res.json({ orders });
  });
  app.post('/api/conversations/:id/orders', requireConversation, orderLimit, upload.single('proof'), async (req, res) => {
    const plan = String(req.body?.plan || '');
    const tier = String(req.body?.tier || '');
    const days = Number(req.body?.days);
    const wallet = String(req.body?.wallet || '');
    if (!Object.hasOwn(PLAN_PRICE, plan) || !Object.hasOwn(TIER_ADDON, tier) || !Number.isInteger(days) || days < 1 || days > 365 || !Object.hasOwn(WALLET_LABEL, wallet)) {
      return res.status(400).json({ error: 'Jenis bot, paket, masa aktif (1–365 hari), atau metode pembayaran tidak valid.' });
    }
    const createdAt = new Date().toISOString();
    let attachment = null;
    try { attachment = await saveAttachment(req.file, req.conversation.id); }
    catch (error) { return res.status(error.status || 400).json({ error: error.message || 'File gagal disimpan.' }); }
    const id = crypto.randomUUID();
    const order = {
      id, conversationId: req.conversation.id, plan, tier, days, wallet,
      priceIDR: days === 25 ? PLAN_PRICE[plan] + TIER_ADDON[tier] + SERVICE_FEE : null,
      status: attachment ? 'perlu_verifikasi' : 'menunggu_transfer',
      proofAttachmentId: attachment?.id || null, createdAt, updatedAt: createdAt,
    };
    const message = {
      id: crypto.randomUUID(), sender: 'customer',
      text: `Permintaan ${PLAN_LABEL[plan]} · paket ${TIER_LABEL[tier]} (${tier}) · ${days} hari · ${wallet}${order.priceIDR !== null ? ` · total nominal draft Rp${new Intl.NumberFormat('id-ID').format(order.priceIDR)} (sudah termasuk biaya layanan Rp${new Intl.NumberFormat('id-ID').format(SERVICE_FEE)})` : ' · total menunggu konfirmasi owner'}${attachment ? ' · bukti gambar dilampirkan' : ''}. Menunggu konfirmasi owner; QR statis tidak memverifikasi pembayaran.`,
      attachmentId: attachment?.id || null, createdAt,
    };
    db.orders.push(order); req.conversation.messages.push(message); req.conversation.updatedAt = createdAt;
    await save();
    return res.status(201).json({ id: order.id, status: order.status, priceIDR: order.priceIDR, tier: order.tier });
  });
  app.delete('/api/conversations/:id', requireConversation, messageLimit, async (req, res) => {
    const conversation = req.conversation;
    const attachmentIds = new Set(db.attachments.filter((file) => file.conversationId === conversation.id).map((file) => file.id));
    const attachments = db.attachments.filter((file) => attachmentIds.has(file.id));
    db.attachments = db.attachments.filter((file) => !attachmentIds.has(file.id));
    db.orders = db.orders.filter((order) => order.conversationId !== conversation.id);
    db.conversations = db.conversations.filter((item) => item.id !== conversation.id);
    await save();
    await Promise.all(attachments.map((file) => fs.unlink(path.join(uploadDir, file.filename)).catch(() => {})));
    res.status(204).end();
  });

  app.post('/api/admin/login', loginLimit, (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!ownerPassword || ownerPassword.length < 12) return res.status(503).json({ error: 'Owner belum menyiapkan password minimal 12 karakter di .env.' });
    if (password.length > 512 || !safeEqual(digest(password), digest(ownerPassword))) return res.status(401).json({ error: 'Password tidak cocok.' });
    const id = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + 8 * 60 * 60 * 1000;
    sessions.set(id, { expiresAt });
    const cookie = `nila_owner=${encodeURIComponent(id)}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=28800${secureCookies ? '; Secure' : ''}`;
    res.setHeader('Set-Cookie', cookie);
    res.json({ ok: true, expiresAt: new Date(expiresAt).toISOString() });
  });
  app.post('/api/admin/logout', requireOwner, requireOwnerMutation, (req, res) => {
    const session = ownerSession(req); if (session) sessions.delete(session.id);
    removeCookie(res); res.json({ ok: true });
  });
  app.get('/api/admin/me', requireOwner, (req, res) => res.json({ ok: true }));
  app.get('/api/admin/conversations', requireOwner, (req, res) => {
    const conversations = [...db.conversations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((conversation) => {
      const last = conversation.messages.at(-1);
      return { id: conversation.id, createdAt: conversation.createdAt, updatedAt: conversation.updatedAt, status: conversation.status, count: conversation.messages.length, preview: String(last?.text || (last?.attachmentId ? 'Lampiran gambar' : 'Percakapan baru')).slice(0, 120) };
    });
    res.json({ conversations });
  });
  app.get('/api/admin/conversations/:id/messages', requireOwner, (req, res) => {
    const conversation = findConversation(req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Percakapan tidak ditemukan.' });
    res.json({ id: conversation.id, status: conversation.status, messages: conversation.messages.map(publicMessage) });
  });
  app.post('/api/admin/conversations/:id/messages', requireOwner, requireOwnerMutation, messageLimit, async (req, res) => {
    const conversation = findConversation(req.params.id);
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!conversation) return res.status(404).json({ error: 'Percakapan tidak ditemukan.' });
    if (!text || text.length > 1200) return res.status(400).json({ error: 'Balasan harus berisi 1–1.200 karakter.' });
    const message = { id: crypto.randomUUID(), sender: 'owner', text, attachmentId: null, createdAt: new Date().toISOString() };
    conversation.messages.push(message); conversation.updatedAt = message.createdAt;
    await save(); res.status(201).json({ message: publicMessage(message) });
  });
  app.get('/api/admin/orders', requireOwner, (req, res) => {
    const orders = [...db.orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((order) => ({
      id: order.id, conversationId: order.conversationId, plan: order.plan, tier: order.tier || 'free', days: order.days,
      wallet: order.wallet, priceIDR: order.priceIDR, status: order.status, proofAttachmentId: order.proofAttachmentId,
      createdAt: order.createdAt,
    }));
    res.json({ orders, statuses: ORDER_STATUSES });
  });
  app.patch('/api/admin/orders/:id', requireOwner, requireOwnerMutation, async (req, res) => {
    const order = db.orders.find((item) => item.id === req.params.id);
    const status = String(req.body?.status || '');
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
    if (!Object.hasOwn(ORDER_STATUSES, status)) return res.status(400).json({ error: 'Status tidak valid.' });
    order.status = status; order.updatedAt = new Date().toISOString();
    const conversation = findConversation(order.conversationId);
    if (conversation) {
      const message = { id: crypto.randomUUID(), sender: 'owner', text: `Pembaruan pesanan: ${ORDER_STATUSES[status]}. Status dicatat manual oleh owner; aktivasi bot otomatis belum tersedia.`, attachmentId: null, createdAt: order.updatedAt };
      conversation.messages.push(message); conversation.updatedAt = message.createdAt;
    }
    await save(); res.json({ ok: true, status, label: ORDER_STATUSES[status] });
  });
  app.get('/api/admin/pairing-code', requireOwner, requireOwnerMutation, async (req, res) => {
    const file = path.join(dataDir, 'pairing-code.json');
    let pairing;
    try { pairing = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch { return res.status(404).json({ error: 'Belum ada kode pairing aktif.' }); }
    await fs.unlink(file).catch(() => {});
    if (typeof pairing.code !== 'string' || !Number.isFinite(pairing.expiresAt) || pairing.expiresAt <= Date.now()) return res.status(410).json({ error: 'Kode pairing sudah kedaluwarsa. Minta pairing baru dengan me-restart bot.' });
    res.json({ code: pairing.code, expiresAt: new Date(pairing.expiresAt).toISOString() });
  });

  app.get('/api/files/:id', async (req, res) => {
    const attachment = db.attachments.find((file) => file.id === req.params.id);
    if (!attachment) return res.status(404).json({ error: 'File tidak ditemukan.' });
    const isOwner = Boolean(ownerSession(req));
    const conversation = findConversation(attachment.conversationId);
    const isCustomer = validConversationToken(req, conversation);
    if (!isOwner && !isCustomer) return res.status(404).json({ error: 'File tidak ditemukan.' });
    const filePath = path.join(uploadDir, attachment.filename);
    res.setHeader('Content-Type', attachment.mime);
    res.setHeader('Content-Length', String(attachment.size));
    res.setHeader('Content-Disposition', `inline; filename="upload${MIME_EXT[attachment.mime]}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    try { return res.send(await fs.readFile(filePath)); }
    catch { return res.status(404).json({ error: 'File tidak tersedia.' }); }
  });

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Endpoint tidak ditemukan.' });
    return res.status(404).send('Halaman tidak ditemukan.');
  });
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof multer.MulterError) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Ukuran file maksimal 1 MB.' : 'Format unggahan tidak valid.' });
    }
    if (error?.message?.startsWith('Format gambar')) return res.status(400).json({ error: error.message });
    console.error('request failed', error?.message || 'unknown error');
    return res.status(500).json({ error: 'Terjadi kesalahan server. Coba lagi nanti.' });
  });
  return app;
}

export async function startServer() {
  const app = await createApp();
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT harus berupa angka 1–65535.');
  if (!process.env.OWNER_PASSWORD || process.env.OWNER_PASSWORD.length < 12) console.warn('OWNER_PASSWORD belum disiapkan; owner inbox dan admin API terkunci.');
  const server = app.listen(port, '0.0.0.0', () => console.log(`Toko Digital Lina aktif pada port ${port}.`));
  const stop = () => server.close(() => process.exit(0));
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer().catch((error) => { console.error('server startup failed:', error.message); process.exitCode = 1; });
}
