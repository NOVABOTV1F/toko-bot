import '../scripts/load-env.js';
import { startPrivateTelegramPolling } from './private-agent.js';
import { sweepAfterJob } from '../bot/src/download-cleanup.js';

const token = String(process.env.TELEGRAM_OWNER_BOT_TOKEN || '').trim();
const ownerChat = String(process.env.OWNER_CHAT_ID || '').trim();

if (!token || !ownerChat) {
  console.log('[telegram] polling tidak dimulai: isi TELEGRAM_OWNER_BOT_TOKEN dan OWNER_CHAT_ID.');
  process.exit(0);
}
if (process.env.TELEGRAM_MODE === 'webhook') {
  console.log('[telegram] mode webhook dipilih; polling tidak dijalankan.');
  process.exit(0);
}
if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) {
  // Pesan sengaja tidak menampilkan token, hanya format yang salah.
  console.error('[telegram] TELEGRAM_OWNER_BOT_TOKEN tidak valid (harus "angka:token" dari @BotFather, tanpa spasi atau tanda kutip).');
  process.exit(0);
}
if (!/^-?\d{1,20}$/.test(ownerChat)) {
  console.error('[telegram] OWNER_CHAT_ID harus berupa user ID numerik (contoh dari /siapa-akuh).');
  process.exit(0);
}

console.log('[telegram] polling dimulai; agent hanya melayani owner yang dikonfigurasi.');
console.log(`[telegram] diagnostics: timeout long-poll ${process.env.TELEGRAM_POLL_TIMEOUT_SEC || 25}s, deleteWebhook ${process.env.TELEGRAM_DELETE_WEBHOOK_ON_START === '0' ? 'off' : 'on'}, status poller di ${process.env.POLLER_STATUS_DIR || 'data/telegram-poller-status'}.`);

// Kegagalan tak tertangkap tidak boleh menghentikan poller (start-all kini menjaga tiap service terpisah).
process.on('unhandledRejection', (reason) => {
  const text = String(reason?.message || reason || 'unknown')
    .replace(/https?:\/\/\S+/gi, '[tautan]')
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]')
    .slice(0, 300);
  console.error(`[telegram] rejection tak tertangkap (proses tetap hidup): ${text}`);
});

// Penjaga ruang disk: sapu file yatim/kadaluarsa dari downloader (whitelist folder saja).
const janitorEnabled = !/^(0|false|off)$/i.test(String(process.env.TELEGRAM_JANITOR || ''));
const janitorHours = Math.max(1, Number(process.env.TELEGRAM_JANITOR_INTERVAL_HOURS) || 6);
async function janitor() {
  try {
    const result = await sweepAfterJob({ env: process.env });
    if (result?.skipped) return;
    if (result?.deletedFiles) console.log(`[telegram] sapuan media: ${result.deletedFiles} file, ${Math.round((result.deleted || 0) / 1048576)} MB dibebaskan`);
  } catch (error) {
    console.warn(`[telegram] sapuan media gagal: ${String(error?.message || error).replace(/https?:\/\/\S+/gi, '[tautan]').slice(0, 160)}`);
  }
}
if (janitorEnabled) {
  setTimeout(janitor, 60 * 1000)?.unref?.();
  setInterval(janitor, janitorHours * 60 * 60 * 1000).unref();
}

startPrivateTelegramPolling().then(() => {
  console.error('[telegram] loop polling selesai tak terduga; proses keluar (code 1) supaya start-all memulai ulang service ini saja.');
  process.exit(1);
}).catch((error) => {
  console.error(`[telegram] polling berhenti: ${String(error?.message || 'unknown').replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]').slice(0, 300)}`);
  process.exit(1);
});
