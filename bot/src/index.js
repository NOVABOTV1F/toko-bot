import '../../scripts/load-env.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from '@whiskeysockets/baileys';
import pino from 'pino';
import { handleMessages } from './handlers.js';
import { pruneMedia } from './storage-maintenance.js';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });
const dataDir = path.resolve('data');
const pairingFile = path.join(dataDir, 'pairing-code.json');
let stopping = false;
const whatsappEnabled = /^(1|true|yes|on)$/i.test(String(process.env.WHATSAPP_ENABLED || ''));
if (!whatsappEnabled) {
  logger.info('WhatsApp bot tidak dijalankan. Set WHATSAPP_ENABLED=1 hanya bila sengaja menautkan akun WhatsApp.');
  process.exit(0);
}

async function saveOwnerPairingCode(code) {
  const expiresAt = Date.now() + 60_000;
  const temporary = `${pairingFile}.${process.pid}.tmp`;
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  await fs.writeFile(temporary, JSON.stringify({ code, expiresAt }), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await fs.rename(temporary, pairingFile);
  await fs.chmod(pairingFile, 0o600);
  const timer = setTimeout(() => fs.unlink(pairingFile).catch(() => {}), 61_000);
  timer.unref();
  logger.info('Kode pairing sementara tersedia di inbox owner selama sekitar satu menit.');
}

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(dataDir, 'auth'));
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
  });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr && !sock.authState.creds.registered && !sock.__pairingRequested) {
      sock.__pairingRequested = true;
      try {
        const number = String(process.env.PAIRING_NUMBER || '').replace(/\D/g, '');
        if (number.length < 8 || number.length > 15) {
          logger.warn('PAIRING_NUMBER belum valid. Isi nomor internasional milik owner di .env untuk membuat pairing code.');
          sock.__pairingRequested = false;
        } else {
          const code = await sock.requestPairingCode(number);
          await saveOwnerPairingCode(code);
        }
      } catch (error) {
        logger.error({ error: error?.message }, 'Pairing code gagal; periksa konfigurasi owner dan mulai ulang bot.');
        sock.__pairingRequested = false;
      }
    }
    if (connection === 'open') {
      await fs.unlink(pairingFile).catch(() => {});
      logger.info('Terhubung ke WhatsApp.');
    }
    if (connection === 'close' && !stopping) {
      if (lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut) {
        logger.error('Sesi logout; hapus data/auth hanya bila ingin menautkan ulang.');
        return;
      }
      setTimeout(() => connect().catch((error) => logger.error({ error: error?.message }, 'Koneksi ulang bot gagal.')), 3000);
    }
  });
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type === 'notify') handleMessages(sock, messages).catch((error) => logger.error({ error: error?.message }, 'Penanganan pesan gagal.'));
  });
  return sock;
}

pruneMedia().then((result) => {
  if (result.deletedBytes) logger.info({ deletedBytes: result.deletedBytes, filesDeleted: result.filesDeleted }, 'old media files cleaned');
  if (result.stillAboveTarget) logger.warn({ checkedBytes: result.checkedBytes }, 'media cache remains above target because only recent files remain');
}).catch((error) => logger.warn({ error: error?.message }, 'media cleanup failed'));
const janitor = setInterval(() => pruneMedia().then((result) => {
  if (result.deletedBytes) logger.info({ deletedBytes: result.deletedBytes, filesDeleted: result.filesDeleted }, 'old media files cleaned');
  if (result.stillAboveTarget) logger.warn({ checkedBytes: result.checkedBytes }, 'media cache remains above target because only recent files remain');
}).catch((error) => logger.warn({ error: error?.message }, 'media cleanup failed')), 30 * 60 * 1000);
janitor.unref();

process.once('SIGINT', () => { stopping = true; process.exit(0); });
process.once('SIGTERM', () => { stopping = true; process.exit(0); });
connect().catch((error) => { logger.error({ error: error?.message }, 'Bot gagal dimulai.'); process.exit(1); });
