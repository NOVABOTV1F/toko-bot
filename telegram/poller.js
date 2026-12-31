import '../scripts/load-env.js';
import { startPrivateTelegramPolling } from './private-agent.js';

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

startPrivateTelegramPolling().then(() => {
  console.error('[telegram] loop polling selesai tak terduga; proses keluar (code 1) supaya start-all memulai ulang service ini saja.');
  process.exit(1);
}).catch((error) => {
  console.error(`[telegram] polling berhenti: ${String(error?.message || 'unknown').replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]').slice(0, 300)}`);
  process.exit(1);
});
