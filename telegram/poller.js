import '../scripts/load-env.js';
import { startPrivateTelegramPolling } from './private-agent.js';

if (!process.env.TELEGRAM_OWNER_BOT_TOKEN || !process.env.OWNER_CHAT_ID) {
  console.log('[telegram] polling tidak dimulai: isi TELEGRAM_OWNER_BOT_TOKEN dan OWNER_CHAT_ID.');
  process.exit(0);
}
if (process.env.TELEGRAM_MODE === 'webhook') {
  console.log('[telegram] mode webhook dipilih; polling tidak dijalankan.');
  process.exit(0);
}
console.log('[telegram] polling dimulai; agent hanya melayani owner yang dikonfigurasi.');
startPrivateTelegramPolling().catch((error) => {
  console.error(`[telegram] polling berhenti: ${error?.message || 'unknown'}`);
  process.exit(1);
});
