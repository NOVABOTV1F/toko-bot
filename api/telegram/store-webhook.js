import '../../scripts/load-env.js';
import { handleStoreTelegramUpdate } from '../../telegram/store-agent.js';

export default async function handler(req,res) {
  if(req.method!=='POST')return res.status(405).json({ok:false});
  const expected=process.env.TELEGRAM_STORE_WEBHOOK_SECRET;
  const actual=req.headers['x-telegram-bot-api-secret-token'];
  if(!expected||actual!==expected)return res.status(401).json({ok:false});
  if(!process.env.TELEGRAM_STORE_BOT_TOKEN)return res.status(503).json({ok:false});
  try {
    await handleStoreTelegramUpdate(req.body,{env:process.env,fetchImpl:fetch});
    return res.status(200).json({ok:true});
  } catch {
    return res.status(500).json({ok:false});
  }
}
