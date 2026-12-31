const enabled = (value) => /^(1|true|yes|on)$/i.test(String(value || ''));

export function enabledServices(env = process.env) {
  const services = [['website', 'server.js']];
  if (enabled(env.WHATSAPP_ENABLED)) services.push(['whatsapp-bot', 'bot/src/index.js']);
  const storeMode = String(env.TELEGRAM_STORE_MODE || 'polling').toLowerCase();
  const ownerMode = String(env.TELEGRAM_MODE || 'polling').toLowerCase();
  if (env.TELEGRAM_STORE_BOT_TOKEN && !['disabled', 'webhook'].includes(storeMode)) services.push(['telegram-customer-store', 'telegram/store-poller.js']);
  if (env.TELEGRAM_OWNER_BOT_TOKEN && env.OWNER_CHAT_ID && ownerMode !== 'webhook') {
    services.push(['telegram-owner-agent', 'telegram/poller.js']);
  }
  return services;
}

export function telegramStartupDiagnostics(env = process.env) {
  const messages = [];
  const storeMode = String(env.TELEGRAM_STORE_MODE || 'polling').toLowerCase();
  if (!env.TELEGRAM_STORE_BOT_TOKEN) {
    messages.push('[telegram-store] polling tidak dijalankan: TELEGRAM_STORE_BOT_TOKEN belum diset.');
  } else if (storeMode === 'disabled' || storeMode === 'webhook') {
    messages.push(`[telegram-store] polling tidak dijalankan: TELEGRAM_STORE_MODE=${storeMode}.`);
  }

  const ownerMode = String(env.TELEGRAM_MODE || 'polling').toLowerCase();
  if (!env.TELEGRAM_OWNER_BOT_TOKEN) {
    messages.push('[telegram-owner-agent] tidak dijalankan: TELEGRAM_OWNER_BOT_TOKEN belum diset.');
  } else if (!env.OWNER_CHAT_ID) {
    messages.push('[telegram-owner-agent] tidak dijalankan: OWNER_CHAT_ID belum diset; chat owner tidak dapat dikenali.');
  } else if (ownerMode === 'webhook') {
    messages.push('[telegram-owner-agent] polling tidak dijalankan: TELEGRAM_MODE=webhook; pastikan webhook owner aktif.');
  }
  return messages;
}
