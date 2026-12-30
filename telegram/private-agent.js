import { aiKeySpec, listAIKeySlots } from '../bot/src/private-keys.js';
import { handleTelegramUpdate, sendTelegramMedia, sendTelegramMessage } from './agent.js';
import { adminStoreLists, moneyIDR, reviewStoreDeposit, reviewStoreOrder, reviewStoreTransfer, storeOrderInfo } from './store-state.js';

function commandParts(text) {
  const match = String(text || '').trim().match(/^[./]([a-zA-Z0-9_+.-]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/);
  return match ? { name: match[1].toLowerCase(), args: (match[2] || '').trim() } : null;
}
function providerSlots(env) {
  return listAIKeySlots(env).map(provider => `${provider.code} ${provider.label}:\n${provider.slots.map(slot => `  ${slot.slotId}${slot.active ? '*' : ''} (${slot.env}): ${slot.configured ? 'terpasang' : 'kosong'}`).join('\n')}`).join('\n');
}
function ownerKeysText(env) {
  return `Slot AI owner:\n${providerSlots(env)}\n\nPemetaan: v1=Gemini, v2=Groq, v3=OpenRouter. Auto bergantian setelah jawaban sukses; HTTP 429 tidak dicoba ulang ke key/provider lain. Key penuh tidak pernah ditampilkan. Isi hanya di linadigital.env/Environment panel privat.`;
}
async function sendCustomerNotice(env, userId, text, fetchImpl) {
  const token = env.TELEGRAM_STORE_BOT_TOKEN; if (!token) return false;
  try { const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({chat_id:String(userId),text}), signal:AbortSignal.timeout(12000) }); const data = await response.json().catch(()=>({})); return Boolean(response.ok && data.ok); } catch { return false; }
}
function setupGuide(order) {
  if (order.plan === 'telegram') return `Telegram: 1) buka @BotFather, /newbot, pilih nama dan username. 2) Simpan token di panel server/Environment HTTPS yang privat saja, jangan kirim ke chat, foto, atau support. 3) Deploy/start layanan bot dan uji. Setup token/deploy belum otomatis di bot ini; tunggu owner menyelesaikan pemasangan.`;
  return `WhatsApp: pemasangan/pairing harus dilakukan owner lewat panel HTTPS yang privat. Scan QR pairing hanya di panel resmi saat owner membuka sesi; jangan kirim QR, pairing code, atau kredensial di chat. Aktivasi WA belum otomatis.`;
}
async function storeAdminCommand(command, message, { env, sendMessage, fetchImpl }) {
  const { name, args } = command; const ownerId=String(env.OWNER_CHAT_ID||'');
  if(name==='store-proof'){if(!args)return reply(message.chat.id,'Format: /store-proof <OrderID/DepositID>',message,sendMessage);const item=await storeOrderInfo(args.split(/\s+/)[0],{env});if(!item?.proof)return reply(message.chat.id,'Bukti belum diunggah atau tidak tersedia untuk ID itu.',message,sendMessage);if(!env.TELEGRAM_STORE_BOT_TOKEN)return reply(message.chat.id,'TELEGRAM_STORE_BOT_TOKEN belum diatur; bukti tidak dapat diteruskan.',message,sendMessage);try{const response=await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_STORE_BOT_TOKEN}/copyMessage`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:ownerId,from_chat_id:item.proof.chatId,message_id:item.proof.messageId}),signal:AbortSignal.timeout(12000)});const data=await response.json().catch(()=>({}));if(!response.ok||!data.ok)throw new Error(data.description||'Gagal meneruskan.');return reply(message.chat.id,`Bukti untuk ${item.id} diteruskan. Verifikasi manual sebelum approve.`,message,sendMessage);}catch{return reply(message.chat.id,'Bukti belum dapat diteruskan oleh bot toko. Minta pelanggan kirim ulang di chat bot toko setelah menekan “Sudah bayar”.',message,sendMessage);}}
  if (name==='store-orders' || name==='store-deposits' || name==='store-transfers') {
    const all=await adminStoreLists({env});
    const rows = name==='store-orders' ? all.orders.map(o=>`${o.id} · ${o.userId} · ${o.plan}/${o.tier} ${o.days}h · ${moneyIDR(o.priceIDR)} · ${o.paymentMethod} · ${o.status}`) : name==='store-deposits' ? all.deposits.map(d=>`${d.id} · ${d.userId} · ${moneyIDR(d.amountIDR)} ${d.paymentMethod} · ${d.status}`) : all.transfers.map(t=>`${t.id} · ${t.senderId} → ${t.receiverId} · ${moneyIDR(t.amountIDR)} · ${t.status}`);
    const title=name==='store-orders'?'Order':name==='store-deposits'?'Deposit':'Transfer';
    return reply(message.chat.id, `${title} yang perlu ditinjau:\n${rows.length?rows.join('\n'):'Tidak ada.'}\n\nGunakan perintah approve/reject yang sesuai.`,message,sendMessage);
  }
  const match=name.match(/^store-(approve|reject|activate)-(order|deposit|transfer)$/);
  if(!match)return null; if(!args)return reply(message.chat.id,`Format: /${name} <ID>`,message,sendMessage);
  const [,verb,kind]=match; let result, targetId=args.split(/\s+/)[0];
  try {
    if(kind==='order'){result=await reviewStoreOrder(targetId,verb==='approve'?'approve':verb==='activate'?'activate':'reject',ownerId,{env});}
    else if(verb==='activate')return reply(message.chat.id,'Perintah activate hanya berlaku untuk order.',message,sendMessage);
    else if(kind==='deposit')result=await reviewStoreDeposit(targetId,verb==='approve'?'approve':'reject',ownerId,{env});
    else result=await reviewStoreTransfer(targetId,verb==='approve'?'approve':'reject',ownerId,{env});
  } catch(error) { return reply(message.chat.id,error.message||'Tindakan gagal.',message,sendMessage); }
  const item=result.order||result.deposit||result.transfer;
  if(!result.changed)return reply(message.chat.id,`${item.id} tidak berubah. Status: ${item.status}.`,message,sendMessage);
  let notice='';
  if(kind==='order') {
    if(verb==='approve') notice=`Order ${item.id} telah disetujui owner. Cek menu Bot Saya untuk status pemasangan. Pembayaran sudah ditinjau manual.`;
    else if(verb==='activate') notice=`Order ${item.id} sudah diaktifkan manual.\n\n${setupGuide(item)}`;
    else notice=`Order ${item.id} ditolak owner. Jika kamu sudah mentransfer, hubungi support untuk tindak lanjut/refund manual.`;
  } else if(kind==='deposit') notice=verb==='approve'?`Deposit ${item.id} terverifikasi manual. Saldo bertambah ${moneyIDR(item.amountIDR)} dan kamu mendapat 1 poin loyalitas.`:`Deposit ${item.id} ditolak. Saldo belum bertambah.`;
  else notice=verb==='approve'?`Transfer ${item.id} disetujui owner. Nominal ${moneyIDR(item.amountIDR)} telah dipindahkan.`:`Transfer ${item.id} ditolak. Saldo yang ditahan telah dilepas.`;
  await sendCustomerNotice(env,item.userId||item.senderId,notice,fetchImpl);
  if(kind==='transfer'&&verb==='approve')await sendCustomerNotice(env,item.receiverId,`Transfer masuk ${moneyIDR(item.amountIDR)} dari user ${item.senderId}.`,fetchImpl);
  return reply(message.chat.id,`${item.id}: ${item.status}. Notifikasi pelanggan ${env.TELEGRAM_STORE_BOT_TOKEN?'dikirim jika chat bot tersedia':'tidak dikirim, token bot pelanggan belum diisi'}.`,message,sendMessage);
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
    if (name.startsWith('store-')) { const handled = await storeAdminCommand(command, message, {env,sendMessage,fetchImpl}); if (handled) return handled; }
    if (name === 'menu' || name === 'help' || name === 'start') return reply(message.chat.id, `TOKO DIGITAL LINA · AGENT OWNER PRIVAT\nAI: /ai\nOwner: /o, /keys, /addkey-v1-2, /usekey-v1-1, /useprovider-v1, /useprovider-auto\nPemetaan: v1 Gemini, v2 Groq, v3 OpenRouter\nMedia: /play, /mp3, /tt, /hd, /hdv, /sa, /brat, /bratpjg, /genefoto\nPencarian: /search, /ytscan, /ytmusicsearch\nUtilitas: /ping, /infocuaca, /artikan, /kamus, /math\n\nAgent hanya membalas DM owner. Toko: /store-orders, /store-deposits, /store-transfers, /store-proof, /store-approve-order, /store-activate-order, /store-reject-order, /store-approve-deposit, /store-reject-deposit, /store-approve-transfer, /store-reject-transfer. Key diisi hanya melalui Environment panel/linadigital.env privat; jangan kirim secret lewat chat.`, message, sendMessage);
    if (name === 'keys' || (name === 'list' && args.toLowerCase() === 'key')) return reply(message.chat.id, ownerKeysText(env), message, sendMessage);
    if (['o', 'aw', 'owner', 'menu_owner', 'menuowner'].includes(name)) return reply(message.chat.id, `PANEL OWNER · ${env.BOT_NAME || 'Toko Digital Lina'}\nAgent ini privat untuk OWNER_CHAT_ID=${ownerId}.\n${ownerKeysText(env)}\n\nPerintah: /keys, /addkey-v1-2, /usekey-v1-1, /useprovider-v1, /useprovider-auto.`, message, sendMessage);
    const add = name.match(/^(?:addkey|newkey)-(v[1-3]|[1-3])-(\d+)$/);
    if (add) {
      const spec = aiKeySpec(add[1], add[2]);
      if (!spec) return reply(message.chat.id, 'Slot tidak valid. Gunakan v1/v2/v3 dengan slot 1–3.', message, sendMessage);
      if (args) return reply(message.chat.id, 'Secret tidak boleh dikirim lewat Telegram. Jangan kirim key di chat; isi langsung di Environment panel/linadigital.env privat. Jika key asli sudah terkirim, rotasi dari dashboard provider.', message, sendMessage);
      const configured = listAIKeySlots(env).find(item => item.code === spec.code)?.slots.find(item => item.slot === spec.slot)?.configured;
      return reply(message.chat.id, `${spec.slotId} adalah ${spec.label} · ${spec.env} · ${configured ? 'sudah terpasang' : 'masih kosong'}. Isi nilainya hanya di Environment panel/linadigital.env privat, lalu restart server.`, message, sendMessage);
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
