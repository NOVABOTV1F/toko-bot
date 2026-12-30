import '../../scripts/load-env.js';
import { handlePrivateTelegramUpdate, sendTelegramMedia, sendTelegramMessage } from '../../telegram/private-agent.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET;
  const actual = req.headers['x-telegram-bot-api-secret-token'];
  if (!expected || actual !== expected) return res.status(401).json({ ok: false });
  const token = process.env.TELEGRAM_OWNER_BOT_TOKEN;
  if (!token || !process.env.OWNER_CHAT_ID) return res.status(503).json({ ok: false });
  try {
    await handlePrivateTelegramUpdate(req.body, {
      env: process.env,
      sendMessage: (chatId, text, options) => sendTelegramMessage(token, chatId, text, fetch, options),
      sendMedia: (chatId, file) => sendTelegramMedia(token, chatId, file),
    });
    return res.status(200).json({ ok: true });
  } catch {
    return res.status(500).json({ ok: false });
  }
}
