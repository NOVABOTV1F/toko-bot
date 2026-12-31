import '../scripts/load-env.js';
import { startStoreTelegramPolling } from './store-agent.js';

const token = String(process.env.TELEGRAM_STORE_BOT_TOKEN || '').trim();

if (!token) {
  console.log('[telegram-store] polling tidak dimulai: isi TELEGRAM_STORE_BOT_TOKEN.');
  process.exit(0);
}
if (process.env.TELEGRAM_STORE_MODE === 'disabled' || process.env.TELEGRAM_STORE_MODE === 'webhook') {
  console.log('[telegram-store] polling dinonaktifkan atau mode webhook dipilih.');
  process.exit(0);
}
if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(token)) {
  console.error('[telegram-store] TELEGRAM_STORE_BOT_TOKEN tidak valid (harus "angka:token" dari @BotFather, tanpa spasi atau tanda kutip).');
  process.exit(0);
}

console.log('[telegram-store] polling dimulai; bot toko melayani menu pelanggan.');
console.log(`[telegram-store] diagnostics: timeout long-poll ${process.env.TELEGRAM_POLL_TIMEOUT_SEC || 25}s, owner notice ${process.env.OWNER_CHAT_ID ? 'terisi' : 'kosong'}.`);

process.on('unhandledRejection', (reason) => {
  const text = String(reason?.message || reason || 'unknown')
    .replace(/https?:\/\/\S+/gi, '[tautan]')
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]')
    .slice(0, 300);
  console.error(`[telegram-store] rejection tak tertangkap (proses tetap hidup): ${text}`);
});

startStoreTelegramPolling().then(() => {
  console.error('[telegram-store] loop polling selesai tak terduga; proses keluar (code 1) supaya start-all memulai ulang service ini saja.');
  process.exit(1);
}).catch((error) => {
  console.error(`[telegram-store] polling berhenti: ${String(error?.message || 'unknown').replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]').slice(0, 300)}`);
  process.exit(1);
});
