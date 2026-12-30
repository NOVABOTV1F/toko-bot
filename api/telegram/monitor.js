import '../../scripts/load-env.js';
import { safePublicHttps, sendTelegramMessage } from '../../telegram/agent.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ ok: false });
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ ok: false });
  const token = process.env.TELEGRAM_OWNER_BOT_TOKEN;
  const owner = process.env.OWNER_CHAT_ID;
  const target = process.env.MONITOR_URL;
  if (!token || !owner || !target) return res.status(503).json({ ok: false });
  try {
    const url = safePublicHttps(target);
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) await sendTelegramMessage(token, owner, `Monitor: ${url.hostname} merespons HTTP ${response.status}.`);
    return res.status(200).json({ ok: true, status: response.status });
  } catch {
    await sendTelegramMessage(token, owner, 'Monitor: URL tidak dapat dijangkau atau responsnya gagal.');
    return res.status(200).json({ ok: true, alert: true });
  }
}
