import test from 'node:test';
import assert from 'node:assert/strict';
import { enabledServices, telegramStartupDiagnostics } from '../scripts/service-config.js';

test('default server runs website only; support phone is not an account credential', () => {
  assert.deepEqual(enabledServices({ SUPPORT_PHONE: 'TEST-SUPPORT-NUMBER' }), [['website', 'server.js']]);
});

test('customer shop token starts only the customer store poller, never the private owner agent', () => {
  assert.deepEqual(enabledServices({ TELEGRAM_STORE_BOT_TOKEN: 'customer-token', OWNER_CHAT_ID: 'test-owner-id' }), [['website', 'server.js'], ['telegram-customer-store', 'telegram/store-poller.js']]);
});

test('customer store polling can be explicitly disabled', () => {
  assert.deepEqual(enabledServices({ TELEGRAM_STORE_BOT_TOKEN:'customer-token', TELEGRAM_STORE_MODE:'disabled' }), [['website','server.js']]);
});

test('only the separate owner bot token starts the owner agent', () => {
  assert.deepEqual(enabledServices({ TELEGRAM_OWNER_BOT_TOKEN: 'owner-token', OWNER_CHAT_ID: 'test-owner-id', TELEGRAM_MODE: 'polling' }), [
    ['website', 'server.js'], ['telegram-owner-agent', 'telegram/poller.js'],
  ]);
});

test('WhatsApp starts only after explicit enable', () => {
  assert.deepEqual(enabledServices({ WHATSAPP_ENABLED: '1' }), [['website', 'server.js'], ['whatsapp-bot', 'bot/src/index.js']]);
});

test('customer store polling does not start in webhook mode', () => {
  assert.deepEqual(enabledServices({ TELEGRAM_STORE_BOT_TOKEN:'customer-token', TELEGRAM_STORE_MODE:'webhook' }), [['website','server.js']]);
});

test('startup diagnostics identify a missing owner bot token without printing any secret', () => {
  const messages = telegramStartupDiagnostics({ TELEGRAM_STORE_BOT_TOKEN: 'store-secret' });
  assert.ok(messages.some(message => message.includes('TELEGRAM_OWNER_BOT_TOKEN belum diset')));
  assert.ok(messages.some(message => message.includes('OWNER_CHAT_ID')) === false);
  assert.ok(messages.every(message => !message.includes('store-secret')));
});

test('startup diagnostics explain webhook and missing owner id modes', () => {
  assert.ok(telegramStartupDiagnostics({ TELEGRAM_OWNER_BOT_TOKEN: 'owner-secret' }).some(message => message.includes('OWNER_CHAT_ID belum diset')));
  assert.ok(telegramStartupDiagnostics({ TELEGRAM_OWNER_BOT_TOKEN: 'owner-secret', OWNER_CHAT_ID: '123', TELEGRAM_MODE: 'webhook' }).some(message => message.includes('webhook owner aktif')));
});

test('Telegram startup service modes are case-normalized consistently with diagnostics', () => {
  assert.deepEqual(enabledServices({ TELEGRAM_OWNER_BOT_TOKEN: 'owner-secret', OWNER_CHAT_ID: '123', TELEGRAM_MODE: 'WEBHOOK' }), [['website', 'server.js']]);
  assert.ok(telegramStartupDiagnostics({ TELEGRAM_OWNER_BOT_TOKEN: 'owner-secret', OWNER_CHAT_ID: '123', TELEGRAM_MODE: 'WEBHOOK' }).some(message => message.includes('webhook owner aktif')));
});
