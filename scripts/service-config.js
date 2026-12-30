const enabled = (value) => /^(1|true|yes|on)$/i.test(String(value || ''));

export function enabledServices(env = process.env) {
  const services = [['website', 'server.js']];
  if (enabled(env.WHATSAPP_ENABLED)) services.push(['whatsapp-bot', 'bot/src/index.js']);
  if (env.TELEGRAM_STORE_BOT_TOKEN && !['disabled','webhook'].includes(env.TELEGRAM_STORE_MODE)) services.push(['telegram-customer-store', 'telegram/store-poller.js']);
  if (env.TELEGRAM_OWNER_BOT_TOKEN && env.OWNER_CHAT_ID && env.TELEGRAM_MODE !== 'webhook') {
    services.push(['telegram-owner-agent', 'telegram/poller.js']);
  }
  return services;
}
