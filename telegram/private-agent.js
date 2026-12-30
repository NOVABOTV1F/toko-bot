import { aiKeySpec, listAIKeySlots } from '../bot/src/private-keys.js';
import { handleTelegramUpdate, sendTelegramMedia, sendTelegramMessage } from './agent.js';

function commandParts(text) {
  const match = String(text || '').trim().match(/^[./]([a-zA-Z0-9_+.-]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/);
  return match ? { name: match[1].toLowerCase(), args: (match[2] || '').trim() } : null;
}
function providerSlots(env) {
  return listAIKeySlots(env).map(provider => `${provider.code} ${provider.label}:\n${provider.slots.map(slot => `  ${slot.slotId}${slot.active ? '*' : ''} (${slot.env}): ${slot.configured ? 'terpasang' : 'kosong'}`).join('\n')}`).join('\n');
}
function ownerKeysText(env) {
  return `Slot AI owner:\n${providerSlots(env)}\n\nPemetaan: v1=Gemini, v2=Groq, v3=OpenRouter. Auto bergantian setelah jawaban sukses; HTTP 429 tidak dicoba ulang ke key/provider lain. Key penuh tidak pernah ditampilkan. Isi hanya di .env/Environment panel privat.`;
}
async function reply(chatId, text, message, sendMessage) {
  if (sendMessage) await sendMessage(chatId, text, { replyTo: message.message_id });
  return { ignored: false, answer: text };
}

/**
 * Strict boundary for @AccountStoreID_bot: only the configured owner's private DM
 * reaches the general-purpose agent. Group messages and other users are ignored.
 * Key values are never accepted in chat; this wrapper only gives secure env names.
 */
export async function handlePrivateTelegramUpdate(update, options = {}) {
  const { env = process.env, sendMessage, sendMedia, fetchImpl = fetch, now, coreHandler = handleTelegramUpdate } = options;
  const message = update?.message;
  if (!message?.chat || message.chat.type !== 'private') return { ignored: true };
  const ownerId = String(env.OWNER_CHAT_ID || '');
  if (!ownerId || String(message.chat.id) !== ownerId || (message.from && String(message.from.id) !== ownerId)) return { ignored: true };

  const sourceText = String(message.text || message.caption || '').slice(0, 12000);
  const command = commandParts(sourceText);
  if (command) {
    const { name, args } = command;
    if (name === 'menu' || name === 'help' || name === 'start') return reply(message.chat.id, `TOKO DIGITAL LINA · AGENT OWNER PRIVAT\nAI: /ai\nOwner: /o, /keys, /addkey-v1-2, /usekey-v1-1, /useprovider-v1, /useprovider-auto\nPemetaan: v1 Gemini, v2 Groq, v3 OpenRouter\nMedia: /play, /mp3, /tt, /hd, /hdv, /sa, /brat, /bratpjg, /genefoto\nPencarian: /search, /ytscan, /ytmusicsearch\nUtilitas: /ping, /infocuaca, /artikan, /kamus, /math\n\nAgent hanya membalas DM owner. Key diisi hanya melalui Environment panel/.env privat; jangan kirim secret lewat chat.`, message, sendMessage);
    if (name === 'keys' || (name === 'list' && args.toLowerCase() === 'key')) return reply(message.chat.id, ownerKeysText(env), message, sendMessage);
    if (['o', 'aw', 'owner', 'menu_owner', 'menuowner'].includes(name)) return reply(message.chat.id, `PANEL OWNER · ${env.BOT_NAME || 'Toko Digital Lina'}\nAgent ini privat untuk OWNER_CHAT_ID=${ownerId}.\n${ownerKeysText(env)}\n\nPerintah: /keys, /addkey-v1-2, /usekey-v1-1, /useprovider-v1, /useprovider-auto.`, message, sendMessage);
    const add = name.match(/^(?:addkey|newkey)-(v[1-3]|[1-3])-(\d+)$/);
    if (add) {
      const spec = aiKeySpec(add[1], add[2]);
      if (!spec) return reply(message.chat.id, 'Slot tidak valid. Gunakan v1/v2/v3 dengan slot 1–3.', message, sendMessage);
      if (args) return reply(message.chat.id, 'Secret tidak boleh dikirim lewat Telegram. Jangan kirim key di chat; isi langsung di Environment panel/.env privat. Jika key asli sudah terkirim, rotasi dari dashboard provider.', message, sendMessage);
      const configured = listAIKeySlots(env).find(item => item.code === spec.code)?.slots.find(item => item.slot === spec.slot)?.configured;
      return reply(message.chat.id, `${spec.slotId} adalah ${spec.label} · ${spec.env} · ${configured ? 'sudah terpasang' : 'masih kosong'}. Isi nilainya hanya di Environment panel/.env privat, lalu restart server.`, message, sendMessage);
    }
    if (name === 'aim' || name === 'aic') return reply(message.chat.id, 'Agent ini hanya memakai tiga provider owner: v1 Gemini, v2 Groq, v3 OpenRouter. Gunakan /ai.', message, sendMessage);
  }

  let safeUpdate = update;
  if (command && (/^usekey-(?:v[1-3]|[1-3])-\d+$/.test(command.name) || /^useprovider-v[1-3]$/.test(command.name))) {
    const rewrittenName = command.name.replace(/^usekey-v([1-3])-(\d+)$/, 'usekey-$1-$2').replace(/^useprovider-v([1-3])$/, 'useprovider-$1');
    const normalized = sourceText.replace(/^[./][a-zA-Z0-9_+.-]+/, `/${rewrittenName}`);
    safeUpdate = { ...update, message: { ...message, text: normalized } };
  }
  // Keep the core agent private even if an old optional channel variable is present.
  const privateEnv = { ...env };
  delete privateEnv.RESEARCH_CHANNEL_ID;
  const result = await coreHandler(safeUpdate, { env: privateEnv, sendMedia, fetchImpl, ...(now ? { now } : {}) });
  if (!result?.ignored && result?.answer) await reply(message.chat.id, result.answer, message, sendMessage);
  return result;
}

export async function startPrivateTelegramPolling({ env = process.env, fetchImpl = fetch, logger = console } = {}) {
  const token = env.TELEGRAM_OWNER_BOT_TOKEN;
  if (!token || !env.OWNER_CHAT_ID) throw new Error('TELEGRAM_OWNER_BOT_TOKEN dan OWNER_CHAT_ID wajib diisi.');
  let offset = 0;
  while (true) {
    try {
      const url = `https://api.telegram.org/bot${token}/getUpdates?timeout=50&allowed_updates=${encodeURIComponent(JSON.stringify(['message']))}${offset ? `&offset=${offset}` : ''}`;
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(65000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(`getUpdates HTTP ${response.status}`);
      for (const update of data.result || []) {
        offset = Math.max(offset, Number(update.update_id || 0) + 1);
        try {
          await handlePrivateTelegramUpdate(update, {
            env, fetchImpl,
            sendMessage: (id, text, opts) => sendTelegramMessage(token, id, text, fetchImpl, opts),
            sendMedia: (id, file) => sendTelegramMedia(token, id, file, fetchImpl),
          });
        } catch (error) { logger.error?.(`[telegram] update gagal: ${error?.message || 'unknown'}`); }
      }
    } catch (error) {
      logger.error?.(`[telegram] polling gagal; coba lagi: ${error?.message || 'unknown'}`);
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
}

export { sendTelegramMedia, sendTelegramMessage };
