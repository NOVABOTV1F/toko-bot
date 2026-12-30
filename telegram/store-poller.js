import '../scripts/load-env.js';
import { startStoreTelegramPolling } from './store-agent.js';

if (!process.env.TELEGRAM_STORE_BOT_TOKEN) {
  console.log('[telegram-store] polling tidak dimulai: isi TELEGRAM_STORE_BOT_TOKEN.');
  process.exit(0);
}
if (process.env.TELEGRAM_STORE_MODE === 'disabled' || process.env.TELEGRAM_STORE_MODE === 'webhook') {
  console.log('[telegram-store] polling dinonaktifkan atau mode webhook dipilih.');
  process.exit(0);
}
console.log('[telegram-store] polling dimulai; bot toko melayani menu pelanggan.');
startStoreTelegramPolling().catch((error) => {
  console.error(`[telegram-store] polling berhenti: ${error?.message || 'unknown'}`);
  process.exit(1);
});
