import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchAnimeImage } from '../bot/src/anime-image.js';
import { normalizeRupiahInput,
  STORE_DURATIONS, STORE_PLANS, STORE_TIERS, adminStoreLists, attachStorePaymentProof, claimStoreDepositPayment,
  claimStoreOrderPayment, createStoreDeposit, createStoreOrder, createStoreTransfer,
  getStoreBalance, getStoreCatalog, getAvailableStoreStock, getStorePaymentDestination, getStorePrice,
  getStoreSupport, getStoreUptimeText, getStoreUser, getStoreOrders, moneyIDR,
  redeemStoreVoucher, setStoreFlow, touchStoreUser,
} from './store-state.js';
import { parseCommand } from './command-text.js';
import { createTelegramPoller } from './polling-loop.js';
import { registerPoller, unregisterPoller, startPollerStatusWriter } from './poller-registry.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_TEXT = 3800;
let activeStorePoller = null;
const safeStoreError = error => String(error?.message||'unknown').replace(/https?:\/\/\S+/gi,'[tautan]').replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g,'[token disamarkan]').replace(/\/bot[^/]+\//g,'/bot[redacted]/').slice(0,400);
const ANIME_ART = ['store-anime-01.jpg','store-anime-02.jpg','store-anime-03.jpg'];
const TIER_KEYS = Object.keys(STORE_TIERS);
const durationText = (n) => `${n} hari`;
const escapeHtml = (s) => String(s || '').replace(/[<>]/g, '');
function dateID(value) {
  try { return new Intl.DateTimeFormat('id-ID', { dateStyle:'long', timeZone:'Asia/Jakarta' }).format(new Date(value)); }
  catch { return 'belum tersedia'; }
}
function buttons(rows) { return { inline_keyboard: rows.map(row => row.map(button => ({ text:button.text, ...(button.callback ? {callback_data:button.callback} : {}), ...(button.url ? {url:button.url} : {}) }))) }; }
function mainMenuKeyboard() { return buttons([
  [{text:'🛒 Beli Bot',callback:'menu:buy'},{text:'👤 Profil & Saldo',callback:'menu:profile'}],
  [{text:'💸 Transfer Saldo',callback:'menu:transfer'},{text:'⭐ User VIP',callback:'menu:vip'}],
  [{text:'🆘 Bantuan / Support',callback:'menu:support'},{text:'🤖 Bot Saya',callback:'menu:mybots'}],
  [{text:'➕ Deposit',callback:'menu:deposit'},{text:'🎟️ Redeem Code',callback:'menu:redeem'}],
]); }
function backMenu() { return buttons([[{text:'⬅️ Menu utama',callback:'menu:home'}]]); }
function money(n) { return moneyIDR(n); }
function tierPriceLine(plan, tier, env) {
  if (tier === 'free') return '25 hari: Rp0 · tanpa biaya';
  const { amount, draft25, pricingEnabled } = getStorePrice({env,plan,tier,days:25});
  if (amount !== null && pricingEnabled) return `25 hari: ${money(amount)}`;
  return draft25 !== null ? `25 hari: draft ${money(draft25)} · checkout belum dibuka` : 'harga belum diatur';
}
async function callApi(token, method, payload, fetchImpl) {
  if (!token) throw new Error('Token bot toko belum diisi.');
  const response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(payload), signal:AbortSignal.timeout(15000) });
  const data = await response.json().catch(()=>({}));
  if (!response.ok || !data.ok) throw new Error(data.description || `Telegram ${method} gagal (${response.status}).`);
  return data.result;
}
async function sendText(token, chatId, text, fetchImpl, keyboard, replyTo) {
  const payload = { chat_id:chatId, text:String(text).slice(0,MAX_TEXT) };
  if (keyboard) payload.reply_markup = keyboard;
  if (replyTo) payload.reply_to_message_id = replyTo;
  return callApi(token,'sendMessage',payload,fetchImpl);
}
async function sendWelcomePhoto(token, chatId, text, fetchImpl, keyboard, animeImageFetcher=fetchAnimeImage) {
  let image;
  try { image = await animeImageFetcher(); }
  catch {
    const file = ANIME_ART[Math.floor(Math.random()*ANIME_ART.length)];
    const encoded = (await fs.readFile(path.join(HERE,'..','public',`${file}.b64`),'utf8')).replace(/\s/g,'');
    image = { buffer:Buffer.from(encoded,'base64'), mime:'image/jpeg', fileName:file };
  }
  const caption = `${String(text).slice(0,640)}${image.credit ? `\n\n${image.credit}` : ''}`.slice(0,1000);
  const body = new FormData();
  body.set('chat_id',String(chatId)); body.set('caption',caption); body.set('photo',new Blob([image.buffer],{type:image.mime||'image/jpeg'}),image.fileName||'anime.jpg');
  if (keyboard) body.set('reply_markup',JSON.stringify(keyboard));
  const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendPhoto`,{method:'POST',body,signal:AbortSignal.timeout(20000)});
  const data=await response.json().catch(()=>({}));if(!response.ok||!data.ok)throw new Error(data.description||`Telegram sendPhoto gagal (${response.status}).`);return data.result;
}
async function answerCallback(token, callbackId, fetchImpl, text='') {
  if (!callbackId) return;
  try { await callApi(token,'answerCallbackQuery',{callback_query_id:callbackId,text:String(text).slice(0,180),show_alert:false},fetchImpl); } catch {}
}
async function ownerNotice(env, text, fetchImpl) {
  if (!env.TELEGRAM_OWNER_BOT_TOKEN || !env.OWNER_CHAT_ID) return false;
  try { await sendText(env.TELEGRAM_OWNER_BOT_TOKEN,env.OWNER_CHAT_ID,`TOKO · TINDAKAN MANUAL\n${text}`,fetchImpl); return true; } catch { return false; }
}
function menuText(user, uptime) {
  const name=escapeHtml(user.firstName||'Teman');
  const greeting=user.starts>1?`Selamat kembali, ${name} 💗`:`Selamat datang, ${name}!`;
  const balance=Number(user.balanceIDR)||0, points=Number(user.loyaltyPoints)||0;
  return `${greeting}\n\nRuntime bot: ${uptime}\nID pengguna: ${user.id}\nMulai: ${dateID(user.firstSeenAt)}\nSaldo kamu, ${name}: ${money(balance)}\nPoin loyalitas: ${points} 🎁\n\n1 pembelian yang selesai atau deposit yang terverifikasi = 1 poin. 1 poin bernilai Rp10.\n\nPilih menu di bawah, atau ketik perintah: /menu, !menu, .menu (saldo: /saldo, bantuan: /bantuan, batal: /cancel).`;
}
async function renderHome(chatId,user,{token,fetchImpl,startedAt,photo=false,animeImageFetcher=fetchAnimeImage}={}) {
  const text=menuText(user,getStoreUptimeText(startedAt));
  if(photo) return sendWelcomePhoto(token,chatId,text,fetchImpl,mainMenuKeyboard(),animeImageFetcher);
  return sendText(token,chatId,text,fetchImpl,mainMenuKeyboard());
}
async function renderPackages(chatId,plan,page,opts) {
  const {env}=opts; const catalog=getStoreCatalog(env)[plan]; const size=3; const start=page*size; const list=TIER_KEYS.slice(start,start+size);
  const stocks={}; for(const tier of list) stocks[tier]=await getAvailableStoreStock(plan,tier,{env});
  const text=`Pilih paket untuk ${STORE_PLANS[plan]} 🌺\n\n${list.map(t=>`• ${STORE_TIERS[t].label}: ${STORE_TIERS[t].summary}\n  ${tierPriceLine(plan,t,env)}\n  ${stocks[t].available===null?'Stok belum ditentukan':`Stok tersedia: ${stocks[t].available}`}`).join('\n\n')}\n\nHarga durasi yang belum dikonfigurasi tidak bisa dibeli. Paket Free tetap Rp0 bila stoknya tersedia; paket berbayar baru menerima order setelah owner mengatur harga, stok, dan nomor tujuan pembayaran.`;
  const rows=list.map(t=>[{text:`${STORE_TIERS[t].label} · ${stocks[t].available===null?'stok ?':`stok ${stocks[t].available}`}`,callback:`buy:tier:${plan}:${t}`}]);
  const nav=[]; if(page>0)nav.push({text:'⬅️ Sebelumnya',callback:`buy:page:${plan}:${page-1}`}); if(start+size<TIER_KEYS.length)nav.push({text:'Selanjutnya ➡️',callback:`buy:page:${plan}:${page+1}`}); if(nav.length)rows.push(nav);rows.push([{text:'⬅️ Pilih jenis bot',callback:'menu:buy'},{text:'Menu utama',callback:'menu:home'}]);
  return sendText(opts.token,chatId,text,opts.fetchImpl,buttons(rows));
}
async function renderTier(chatId,plan,tier,opts) {
  const item=getStoreCatalog(opts.env)[plan]?.[tier];if(!item)return sendText(opts.token,chatId,'Paket tidak ditemukan.',opts.fetchImpl,backMenu());
  const stockData=await getAvailableStoreStock(plan,tier,{env:opts.env});
  const text=`Paket: ${item.label}\nJenis bot: ${STORE_PLANS[plan]}\n${stockData.available===null?'Stok belum ditentukan':`Stok tersedia: ${stockData.available}`}\n\n⚙️ Spesifikasi\n${item.specs}\n\nHarga draft 25 hari: ${tierPriceLine(plan,tier,opts.env)}\n\nPilih durasi:`;
  const rows=[]; for(let i=0;i<STORE_DURATIONS.length;i+=2) rows.push(STORE_DURATIONS.slice(i,i+2).map(days=>({text:`${days} hari`,callback:`buy:duration:${plan}:${tier}:${days}`})));
  rows.push([{text:'⬅️ Kembali ke paket',callback:`buy:page:${plan}:0`},{text:'Menu utama',callback:'menu:home'}]);
  return sendText(opts.token,chatId,text,opts.fetchImpl,buttons(rows));
}
async function renderDuration(chatId,userId,plan,tier,days,opts) {
  const item=getStoreCatalog(opts.env)[plan]?.[tier]; if(!item)return sendText(opts.token,chatId,'Paket tidak ditemukan.',opts.fetchImpl,backMenu());
  const {amount,draft25,pricingEnabled}=getStorePrice({env:opts.env,plan,tier,days});
  const stockData=await getAvailableStoreStock(plan,tier,{env:opts.env}); const remaining=stockData.available; const stock=remaining===null?'belum ditentukan':String(remaining);
  const summary=amount!==null&&pricingEnabled?money(amount):tier==='free'?'Rp0 (gratis)':days===25&&draft25!==null?`${money(draft25)} (draft, belum dikunci)`:'belum diatur';
  let text=`Paket: ${item.label}\nJenis: ${STORE_PLANS[plan]}\nDurasi: ${durationText(days)}\nStok tersedia: ${stock}\nTotal: ${summary}\n\n`;
  if(remaining===null)text+='Owner belum mengatur stok. Pesanan belum dibuat.\n';
  else if(remaining===0)text+='Stok belum dibuka atau sudah habis. Pesanan belum dibuat.\n';
  else if(tier==='free')text+='Paket Free tanpa biaya. Ajukan, lalu owner akan cek dan mengaktifkannya manual.\n';
  else if(amount===null)text+='Harga untuk durasi ini belum dikunci. Belum ada order atau pembayaran.\n';
  else if(!pricingEnabled)text+='Checkout masih dikunci. Angka draft tidak boleh dipakai untuk transfer.\n';
  else text+='Pilih cara bayar. Semua pembayaran diperiksa manual, bukan terdeteksi otomatis.\n';
  const rows=[];
  if(remaining>0&&tier==='free') rows.push([{text:'Ajukan paket Free · Rp0',callback:`buy:free:${plan}:${tier}:${days}`}]);
  if(remaining>0&&tier!=='free'&&amount!==null&&pricingEnabled){
    const balance=await getStoreBalance(userId,{env:opts.env});
    if(balance?.availableIDR>=amount)rows.push([{text:`Pakai saldo · ${money(amount)}`,callback:`buy:pay:${plan}:${tier}:${days}:Saldo`}]);
    const dana=getStorePaymentDestination(opts.env,'DANA'),gopay=getStorePaymentDestination(opts.env,'GoPay');
    if(dana)rows.push([{text:'Bayar DANA',callback:`buy:pay:${plan}:${tier}:${days}:DANA`}]);
    if(gopay)rows.push([{text:'Bayar GoPay',callback:`buy:pay:${plan}:${tier}:${days}:GoPay`}]);
    if(!dana&&!gopay)text+='Nomor DANA/GoPay belum diatur. Belum ada pembayaran yang bisa dibuat.\n';
    if(balance?.availableIDR<amount)rows.push([{text:'➕ Deposit saldo',callback:'menu:deposit'}]);
  }
  rows.push([{text:'⬅️ Kembali ke paket',callback:`buy:page:${plan}:0`},{text:'Menu utama',callback:'menu:home'}]);
  return sendText(opts.token,chatId,text,opts.fetchImpl,buttons(rows));
}
function paymentInstructions({id,plan,tier,days,amount,method,destination,label='Pesanan'}) {
 const itemLine=label==='🤳 Deposit Saldo'?`Deposit saldo: ${money(amount)}`:`Paket: ${STORE_TIERS[tier]?.label||tier} · ${STORE_PLANS[plan]||plan} (${days} hari)`;
 return `${label}\n\n${itemLine}\nTotal: ${money(amount)}\nOrder ID: ${id}\nMetode: ${method}\nTujuan: ${destination}\n\n1. Simpan/catat Order ID.\n2. Transfer nominal tepat ke nomor di atas.\n3. Setelah transfer, tekan “Sudah bayar”.\n\nPembayaran dicek owner secara manual. Tidak ada deteksi otomatis; jangan kirim PIN/OTP atau data rahasia lewat chat.`;
}
function statusLabel(s){return ({menunggu_pembayaran:'Menunggu pembayaran',perlu_verifikasi:'Menunggu verifikasi manual',menunggu_owner:'Menunggu owner',disetujui_manual:'Disetujui owner',aktif_manual:'Aktif manual',ditolak:'Ditolak',kedaluwarsa:'Kedaluwarsa'})[s]||s;}
async function showProfile(chatId,userId,opts){const user=await getStoreUser(userId,{env:opts.env});const balance=await getStoreBalance(userId,{env:opts.env});return sendText(opts.token,chatId,`👤 Profil & Saldo\nNama: ${escapeHtml(user?.firstName)}\nID Telegram: ${userId}\nMulai: ${dateID(user?.firstSeenAt)}\nSaldo: ${money(balance?.balanceIDR||0)}\nSaldo tersedia: ${money(balance?.availableIDR||0)}\nSaldo ditahan untuk proses: ${money(balance?.heldIDR||0)}\nPoin loyalitas: ${balance?.loyaltyPoints||0} 🎁\nNilai poin: 1 poin = Rp10. Deposit harus diverifikasi owner dulu.`,opts.fetchImpl,buttons([[{text:'➕ Deposit',callback:'menu:deposit'},{text:'🛒 Beli Bot',callback:'menu:buy'}],[{text:'⬅️ Menu utama',callback:'menu:home'}]]));}
async function showMyBots(chatId,userId,opts){const orders=await getStoreOrders(userId,{env:opts.env});if(!orders.length)return sendText(opts.token,chatId,'🤖 Bot Saya\nBelum ada pesanan. Setelah order disetujui owner, statusnya muncul di sini.',opts.fetchImpl,buttons([[{text:'🛒 Beli Bot',callback:'menu:buy'},{text:'⬅️ Menu utama',callback:'menu:home'}]]));const text='🤖 Bot Saya\n\n'+orders.map(o=>`${o.id}\n${STORE_PLANS[o.plan]} · ${STORE_TIERS[o.tier]?.label||o.tier} · ${o.days} hari\n${money(o.priceIDR)} · ${statusLabel(o.status)}`).join('\n\n');return sendText(opts.token,chatId,text,opts.fetchImpl,backMenu());}
async function supportText(chatId,opts){const s=getStoreSupport(opts.env);const rows=[];if(/^[A-Za-z0-9_]{5,32}$/.test(s.username))rows.push([{text:`Chat Telegram @${s.username}`,url:`https://t.me/${s.username}`}]);if(s.phone){const digits=s.phone.replace(/\D/g,'');const intl=digits.startsWith('0')?`62${digits.slice(1)}`:digits;rows.push([{text:'Chat bantuan WhatsApp',url:`https://wa.me/${intl}`}]);}rows.push([{text:'⬅️ Menu utama',callback:'menu:home'}]);const contact=`WhatsApp bantuan: ${s.phone||'nomor belum diatur'} (kontak bantuan saja, bukan nomor akses/owner bot)\nTelegram: ${/^[A-Za-z0-9_]{5,32}$/.test(s.username)?`@${s.username}`:'kontak Telegram belum diatur'}\n\nJangan kirim token bot, PIN, OTP, atau password di chat.`;return sendText(opts.token,chatId,`🆘 Bantuan / Support\nKontak: ${s.name}\n${contact}`,opts.fetchImpl,buttons(rows));}
async function beginTransfer(chatId,userId,opts){await setStoreFlow(userId,{type:'transfer-recipient'},{env:opts.env});return sendText(opts.token,chatId,'💸 Transfer Saldo\nMasukkan ID Telegram penerima. Penerima harus sudah pernah membuka bot dengan /start. Transfer baru diproses setelah owner menyetujuinya.',opts.fetchImpl,buttons([[{text:'Batal',callback:'menu:home'}]]));}
async function beginRedeem(chatId,userId,opts){await setStoreFlow(userId,{type:'redeem'},{env:opts.env});return sendText(opts.token,chatId,'🎟️ Redeem Code\nKirim kode redeem sekarang. Kode hanya bisa digunakan sesuai jumlah/batas yang owner atur.',opts.fetchImpl,buttons([[{text:'Batal',callback:'menu:home'}]]));}
async function beginDeposit(chatId,opts){const rows=[[5000,10000],[20000,50000],[100000,250000]].map(pair=>pair.map(n=>({text:money(n),callback:`deposit:amount:${n}`})));rows.push([{text:'Nominal lain',callback:'deposit:custom'}],[{text:'⬅️ Menu utama',callback:'menu:home'}]);return sendText(opts.token,chatId,'➕ Deposit Saldo\nPilih nominal deposit. Batas Rp1.000–Rp10.000.000. Deposit dikreditkan dan mendapat 1 poin loyalitas hanya setelah diverifikasi manual owner.',opts.fetchImpl,buttons(rows));}
async function showDepositMethods(chatId,userId,amount,opts,updateId){await setStoreFlow(userId,{type:'deposit-method',amountIDR:amount,sourceUpdateId:String(updateId||'')},{env:opts.env});const rows=[];if(!/^(1|true|yes|on)$/i.test(String(opts.env.STORE_PRICING_ENABLED||'')))return sendText(opts.token,chatId,'Deposit belum dibuka. Owner perlu mengunci harga dan konfigurasi pembayaran dahulu. Belum ada order atau pembayaran dibuat.',opts.fetchImpl,backMenu());if(opts.env.STORE_DANA_PHONE)rows.push([{text:'DANA',callback:`deposit:pay:${amount}:DANA`}]);if(opts.env.STORE_GOPAY_PHONE)rows.push([{text:'GoPay',callback:`deposit:pay:${amount}:GoPay`}]);if(!rows.length)return sendText(opts.token,chatId,'Nomor tujuan DANA/GoPay belum diatur. Belum ada deposit/pembayaran dibuat. Hubungi support; jangan transfer dulu.',opts.fetchImpl,backMenu());rows.push([{text:'⬅️ Menu utama',callback:'menu:home'}]);return sendText(opts.token,chatId,`Deposit ${money(amount)}\nPilih metode pembayaran. Checkout hanya aktif setelah owner membuka konfigurasi.`,opts.fetchImpl,buttons(rows));}
async function handlePaymentProof(message,update,opts){
  const userId=String(message.from.id);const photo=message.photo?.at(-1);const doc=message.document;
  if(!photo&&!doc)return null;
  if(doc&&!/^image\/(?:jpeg|png|webp|pdf)$/i.test(String(doc.mime_type||'')))return sendText(opts.token,message.chat.id,'Bukti harus berupa gambar atau PDF saja. Jangan kirim file lain.',opts.fetchImpl,backMenu());
  try{const result=await attachStorePaymentProof({userId,updateId:update.update_id,messageId:message.message_id,fileId:photo?.file_id||doc.file_id,mediaType:photo?'photo':'document',fileSize:photo?.file_size||doc.file_size||0,env:opts.env});
    if(!result.duplicate){const entityLabel=result.entity==='deposit'?'deposit':'order';await ownerNotice(opts.env,`Bukti pembayaran diterima untuk ${entityLabel} ${result.entityId}\nUser: ${userId}\nOwner dapat mengambilnya dengan /store-proof ${result.entityId}. Verifikasi manual.`,opts.fetchImpl);
      if(opts.env.OWNER_CHAT_ID){try{await callApi(opts.token,'copyMessage',{chat_id:opts.env.OWNER_CHAT_ID,from_chat_id:userId,message_id:message.message_id},opts.fetchImpl);}catch{}}
    }
    return sendText(opts.token,message.chat.id,`Bukti diterima untuk ${result.entityId}. Owner tetap harus memeriksa transfer secara manual sebelum menyetujui.`,opts.fetchImpl,backMenu());
  }catch(error){return sendText(opts.token,message.chat.id,`${error.message||'Bukti tidak dapat diterima.'}\nKirim screenshot setelah menekan “Sudah bayar”.`,opts.fetchImpl,backMenu());}
}
async function completeTextFlow(message,update,opts){const userId=String(message.from.id),chatId=message.chat.id;const user=await getStoreUser(userId,{env:opts.env});const text=String(message.text||'').trim();if(!user?.flow)return null;
  if(user.flow.type==='transfer-recipient'){
    if(!/^\d{1,20}$/.test(text)||text===userId)return sendText(opts.token,chatId,'ID harus berupa angka Telegram yang valid, bukan ID akun sendiri. Coba lagi atau tekan Batal.',opts.fetchImpl,buttons([[{text:'Batal',callback:'menu:home'}]]));
    await setStoreFlow(userId,{type:'transfer-amount',receiverId:text},{env:opts.env});return sendText(opts.token,chatId,'Sekarang masukkan nominal transfer dalam rupiah, angka saja (minimal 1000). Transfer menunggu persetujuan owner.',opts.fetchImpl,buttons([[{text:'Batal',callback:'menu:home'}]]));
  }
  if(user.flow.type==='transfer-amount'){
    try{const result=await createStoreTransfer({senderId:userId,receiverId:user.flow.receiverId,amountIDR:Number(text.replace(/[^\d]/g,'')),updateId:update.update_id,env:opts.env});await setStoreFlow(userId,null,{env:opts.env});const t=result.transfer;await ownerNotice(opts.env,`Permintaan transfer ${t.id}\nPengirim: ${t.senderId}\nPenerima: ${t.receiverId}\nNominal: ${money(t.amountIDR)}\nTinjau dengan /store-transfers lalu /store-approve-transfer ${t.id} atau /store-reject-transfer ${t.id}.`,opts.fetchImpl);return sendText(opts.token,chatId,`Transfer tercatat: ${t.id}\nNominal: ${money(t.amountIDR)}\nStatus: menunggu persetujuan owner. Saldo ditahan sementara; tidak ada pemotongan final sampai disetujui.`,opts.fetchImpl,backMenu());}catch(error){return sendText(opts.token,chatId,`${error.message}\nCoba angka lain atau tekan Batal.`,opts.fetchImpl,buttons([[{text:'Batal',callback:'menu:home'}]]));}
  }
  if(user.flow.type==='redeem'){
    try{const result=await redeemStoreVoucher({userId,code:text,updateId:update.update_id,env:opts.env});
      if(!result?.ok)return sendText(opts.token,chatId,`${result?.error||'Kode tidak dapat digunakan.'}\nCoba kode lain atau ketik /menu.`,opts.fetchImpl,backMenu());
      await setStoreFlow(userId,null,{env:opts.env});
      const added=Number(result.amountIDR)||0;
      if(result.kind==='tier'){
        return sendText(opts.token,chatId,`Kode berhasil. Paket ${result.tier} aktif sampai ${String(result.expiresAt||'').slice(0,10)}.${result.previousExpiresAt?` Sisa paket lama ditumpuk (sebelumnya ${result.previousExpiresAt.slice(0,10)}).`:''} Diskon ${result.discountPercent||0}% berlaku saat checkout.`,opts.fetchImpl,backMenu());
      }
      if(result.kind==='diskon'){
        return sendText(opts.token,chatId,`Kode berhasil. Diskon ${result.discountPercent||0}% aktif sampai ${String(result.expiresAt||'').slice(0,10)}. Diskon dipakai otomatis saat checkout.`,opts.fetchImpl,backMenu());
      }
      return sendText(opts.token,chatId,result.duplicate?`Kode itu sudah pernah kamu pakai sebelumnya. Saldo tidak bertambah dua kali (Rp${added.toLocaleString('id-ID')}).`:`Kode berhasil digunakan. Saldo bertambah ${money(added)}. Cek saldo dengan Profil & Saldo.`,opts.fetchImpl,backMenu());}catch(error){return sendText(opts.token,chatId,`${error.message}\nCoba kode lain atau tekan Batal.`,opts.fetchImpl,buttons([[{text:'Batal',callback:'menu:home'}]]));}
  }
  if(user.flow.type==='deposit-amount'){
    let amount;try{amount=normalizeRupiahInput(text,{minIDR:1000,maxIDR:10000000,label:'Nominal deposit'});}catch(error){return sendText(opts.token,chatId,`Nominal deposit ditolak: ${String(error?.message||error).slice(0,160)}\nBalas angka lagi (contoh: 10000 atau Rp10.000), atau /batal.`);}
    try{await setStoreFlow(userId,{type:'deposit-method',amountIDR:amount},{env:opts.env});return showDepositMethods(chatId,userId,amount,opts,update.update_id);}catch(error){return sendText(opts.token,chatId,`${error.message}\nMasukkan angka lagi atau tekan Batal.`,opts.fetchImpl,buttons([[{text:'Batal',callback:'menu:home'}]]));}
  }
  return null;
}
async function handleCallback(update,opts){const q=update.callback_query,chatId=q.message?.chat?.id,userId=String(q.from?.id||'');if(!q.message?.chat||q.message.chat.type!=='private'||String(chatId)!==userId)return{ignored:true};await answerCallback(opts.token,q.id,opts.fetchImpl);const p=String(q.data||'').split(':');
  try{
    if(p[0]==='menu'){
      if(p[1]==='home'){const user=await getStoreUser(userId,{env:opts.env});return renderHome(chatId,user,{...opts,photo:false});}
      if(p[1]==='buy')return sendText(opts.token,chatId,'Pilih jenis bot sesuai pilihanmu 💕',opts.fetchImpl,buttons([[{text:'Bot Telegram',callback:'buy:plan:telegram'},{text:'Bot WA',callback:'buy:plan:whatsapp'}],[{text:'⬅️ Menu utama',callback:'menu:home'}]]));
      if(p[1]==='profile')return showProfile(chatId,userId,opts);
      if(p[1]==='transfer')return beginTransfer(chatId,userId,opts);
      if(p[1]==='vip'){const vip=String(opts.env.STORE_VIP_TEXT||'').trim();return sendText(opts.token,chatId,`⭐ User VIP\n${vip||'Syarat, harga, dan benefit VIP belum diatur owner. Fitur VIP belum menerima order atau pembayaran.'}`,opts.fetchImpl,backMenu());}
      if(p[1]==='support')return supportText(chatId,opts);
      if(p[1]==='mybots')return showMyBots(chatId,userId,opts);
      if(p[1]==='deposit')return beginDeposit(chatId,opts);
      if(p[1]==='redeem')return beginRedeem(chatId,userId,opts);
    }
    if(p[0]==='buy'&&p[1]==='plan'&&Object.hasOwn(STORE_PLANS,p[2]))return renderPackages(chatId,p[2],0,opts);
    if(p[0]==='buy'&&p[1]==='page'&&Object.hasOwn(STORE_PLANS,p[2]))return renderPackages(chatId,p[2],Math.max(0,Number(p[3])||0),opts);
    if(p[0]==='buy'&&p[1]==='tier'&&Object.hasOwn(STORE_PLANS,p[2])&&Object.hasOwn(STORE_TIERS,p[3]))return renderTier(chatId,p[2],p[3],opts);
    if(p[0]==='buy'&&p[1]==='duration'&&Object.hasOwn(STORE_PLANS,p[2])&&Object.hasOwn(STORE_TIERS,p[3])&&STORE_DURATIONS.includes(Number(p[4])))return renderDuration(chatId,userId,p[2],p[3],Number(p[4]),opts);
    if(p[0]==='buy'&&p[1]==='free'&&Object.hasOwn(STORE_PLANS,p[2])&&p[3]==='free'&&STORE_DURATIONS.includes(Number(p[4]))){
      const result=await createStoreOrder({userId,plan:p[2],tier:'free',days:Number(p[4]),paymentMethod:'Gratis',updateId:update.update_id,env:opts.env});const o=result.order;if(!result.duplicate)await ownerNotice(opts.env,`Permintaan paket Free ${o.id}\nUser: ${userId}\nJenis: ${STORE_PLANS[o.plan]} · ${o.days} hari.\nTinjau dengan /store-orders lalu /store-approve-order ${o.id} atau /store-reject-order ${o.id}.`,opts.fetchImpl);return sendText(opts.token,chatId,`📦 Paket: Free (${o.days} hari)\n💰 Total: Rp0\n📋 Order ID: ${o.id}\nStatus: menunggu persetujuan owner. Tidak ada biaya dan jangan transfer.`,opts.fetchImpl,buttons([[{text:'🤖 Bot Saya',callback:'menu:mybots'},{text:'⬅️ Menu utama',callback:'menu:home'}]]));
    }
    if(p[0]==='buy'&&p[1]==='pay'&&Object.hasOwn(STORE_PLANS,p[2])&&Object.hasOwn(STORE_TIERS,p[3])&&STORE_DURATIONS.includes(Number(p[4]))&&['DANA','GoPay','Saldo'].includes(p[5])){
      const plan=p[2],tier=p[3],days=Number(p[4]),method=p[5];const result=await createStoreOrder({userId,plan,tier,days,paymentMethod:method,updateId:update.update_id,env:opts.env});const o=result.order;
      if(!result.duplicate)await ownerNotice(opts.env,`Order menunggu ${method==='Saldo'?'persetujuan':'pembayaran'} ${o.id}\nUser: ${userId}\n${STORE_PLANS[plan]} · ${STORE_TIERS[tier].label} · ${days} hari\nTotal: ${money(o.priceIDR)} · ${method}.`,opts.fetchImpl);
      if(method==='Saldo')return sendText(opts.token,chatId,`📦 Paket: ${STORE_TIERS[tier].label} (${days} hari)\n💰 Total: ${money(o.priceIDR)} dari saldo\n📋 Order ID: ${o.id}\nSaldo ditahan sementara; menunggu persetujuan owner.`,opts.fetchImpl,buttons([[{text:'🤖 Bot Saya',callback:'menu:mybots'},{text:'⬅️ Menu utama',callback:'menu:home'}]]));
      return sendText(opts.token,chatId,paymentInstructions({id:o.id,plan,tier,days,amount:o.priceIDR,method,destination:o.paymentDestination}),opts.fetchImpl,buttons([[{text:'✅ Sudah bayar',callback:`claim:order:${o.id}`}],[{text:'🤖 Bot Saya',callback:'menu:mybots'},{text:'⬅️ Menu utama',callback:'menu:home'}]]));
    }
    if(p[0]==='claim'&&p[1]==='order') {const result=await claimStoreOrderPayment(p.slice(2).join(':'),userId,update.update_id,{env:opts.env});if(result.changed)await ownerNotice(opts.env,`User mengaku sudah membayar order ${result.order.id}\nUser: ${userId}\nTotal: ${money(result.order.priceIDR)} · ${result.order.paymentMethod}.\nMinta screenshot bukti di chat ini; verifikasi manual sebelum /store-approve-order ${result.order.id} atau /store-reject-order ${result.order.id}.`,opts.fetchImpl);return sendText(opts.token,chatId,`Order ${result.order.id} dicatat menunggu verifikasi manual owner. Kirim screenshot bukti pembayaran di chat ini (tanpa PIN/OTP); status belum dianggap lunas otomatis.`,opts.fetchImpl,backMenu());}
    if(p[0]==='deposit'&&p[1]==='amount'){return showDepositMethods(chatId,userId,Number(p[2]),opts,update.update_id);}
    if(p[0]==='deposit'&&p[1]==='custom'){await setStoreFlow(userId,{type:'deposit-amount'},{env:opts.env});return sendText(opts.token,chatId,'Kirim nominal deposit angka saja, Rp1.000–Rp10.000.000.',opts.fetchImpl,buttons([[{text:'Batal',callback:'menu:home'}]]));}
    if(p[0]==='deposit'&&p[1]==='pay'&&['DANA','GoPay'].includes(p[3])){const amount=Number(p[2]);const result=await createStoreDeposit({userId,amountIDR:amount,paymentMethod:p[3],updateId:update.update_id,env:opts.env});const d=result.deposit;if(!result.duplicate)await ownerNotice(opts.env,`Permintaan deposit ${d.id}\nUser: ${userId}\nNominal: ${money(d.amountIDR)} · ${d.paymentMethod}.`,opts.fetchImpl);return sendText(opts.token,chatId,paymentInstructions({id:d.id,plan:'Saldo',tier:'',days:'',amount:d.amountIDR,method:d.paymentMethod,destination:d.paymentDestination,label:'🤳 Deposit Saldo'}),opts.fetchImpl,buttons([[{text:'✅ Sudah bayar',callback:`claim:deposit:${d.id}`}],[{text:'⬅️ Menu utama',callback:'menu:home'}]]));}
    if(p[0]==='claim'&&p[1]==='deposit'){const result=await claimStoreDepositPayment(p.slice(2).join(':'),userId,update.update_id,{env:opts.env});if(result.changed)await ownerNotice(opts.env,`User mengaku sudah membayar deposit ${result.deposit.id}\nUser: ${userId}\nNominal: ${money(result.deposit.amountIDR)} · ${result.deposit.paymentMethod}. Minta screenshot di chat ini; verifikasi manual lalu /store-approve-deposit ${result.deposit.id} atau /store-reject-deposit ${result.deposit.id}.`,opts.fetchImpl);return sendText(opts.token,chatId,`Deposit ${result.deposit.id} menunggu verifikasi manual owner. Saldo belum bertambah. Kirim screenshot bukti di chat ini, jangan sertakan PIN/OTP.`,opts.fetchImpl,backMenu());}
    if(p[0]==='transfer'&&p[1]==='start')return beginTransfer(chatId,userId,opts);
    if(p[0]==='redeem'&&p[1]==='start')return beginRedeem(chatId,userId,opts);
    if(p[0]==='cancel'){await setStoreFlow(userId,null,{env:opts.env});return sendText(opts.token,chatId,'Proses dibatalkan.',opts.fetchImpl,backMenu());}
  }catch(error){return sendText(opts.token,chatId,`${error.message||'Proses gagal.'}\n\nKalau ada keraguan, jangan transfer dulu.`,opts.fetchImpl,buttons([[{text:'⬅️ Menu utama',callback:'menu:home'}]]));}
  return sendText(opts.token,chatId,'Tombol sudah tidak berlaku. Buka /start untuk menu terbaru.',opts.fetchImpl,backMenu());
}

// Perintah teks pelanggan: "/menu", "!menu", ".menu" harus sama hasilnya.
const TEXT_ACTIONS = {
  menu: 'home', home: 'home', start: 'home', main: 'home',
  saldo: 'profile', profile: 'profile', profil: 'profile', saya: 'mybots', order: 'mybots', orders: 'mybots',
  beli: 'buy', shop: 'buy', katalog: 'buy',
  deposit: 'deposit', topup: 'deposit', isi: 'deposit',
  transfer: 'transfer', kirim: 'transfer',
  redeem: 'redeem', voucher: 'redeem', kode: 'redeem',
  vip: 'vip', bantuan: 'support', help: 'support', support: 'support', admin: 'support',
  cancel: 'cancel', batal: 'cancel',
};
export async function handleStoreTelegramUpdate(update,{env=process.env,fetchImpl=fetch,now=()=>new Date(),startedAt=Date.now(),logger=console,animeImageFetcher=fetchAnimeImage}={}){
  const token=env.TELEGRAM_STORE_BOT_TOKEN;if(!token)return{ignored:true,reason:'missing-token'};
  const q=update?.callback_query;
  if(q){const chat=q.message?.chat;if(!chat||chat.type!=='private')return{ignored:true};const from=q.from||{};await touchStoreUser(from,{env,now:now().toISOString()});await handleCallback(update,{env,fetchImpl,token,startedAt});return{ignored:false};}
  const message=update?.message;if(!message?.chat)return{ignored:true};if(message.chat.type!=='private')return{ignored:true};
  const from=message.from||{};const text=String(message.text||'').trim();
  const command=parseCommand(text);
  const action=command?(TEXT_ACTIONS[command.name]||''):'';
  const isStart=command?.name==='start';
  const isMenu=action==='home';
  const user=await touchStoreUser(from,{env,now:now().toISOString(),updateId:update.update_id,isStart});
  if(isMenu){await renderHome(message.chat.id,user,{token,fetchImpl,startedAt,env,photo:isStart,animeImageFetcher});return{ignored:false,command:command?.name};}
  if(action&&action!=='home'){
    const chatId=message.chat.id;
    if(action==='cancel'){await setStoreFlow(user.id,null,{env});await sendText(token,chatId,'Proses dibatalkan. Ketik /menu (atau !menu / .menu) untuk kembali.',fetchImpl,backMenu());return{ignored:false,command:command.name};}
    if(action==='profile')return{ignored:false,command:command.name,awaited:await showProfile(chatId,user.id,{token,fetchImpl,env,startedAt})};
    if(action==='mybots')return{ignored:false,command:command.name,awaited:await showMyBots(chatId,user.id,{token,fetchImpl,env,startedAt})};
    if(action==='support')return{ignored:false,command:command.name,awaited:await supportText(chatId,{token,fetchImpl,env,startedAt})};
    if(action==='transfer')return{ignored:false,command:command.name,awaited:await beginTransfer(chatId,user.id,{token,fetchImpl,env,startedAt})};
    if(action==='redeem')return{ignored:false,command:command.name,awaited:await beginRedeem(chatId,user.id,{token,fetchImpl,env,startedAt})};
    if(action==='deposit')return{ignored:false,command:command.name,awaited:await beginDeposit(chatId,{token,fetchImpl,env,startedAt})};
    if(action==='vip'){const vip=String(env.STORE_VIP_TEXT||'').trim();return{ignored:false,command:command.name,awaited:await sendText(token,chatId,`⭐ User VIP\n${vip||'Syarat, harga, dan benefit VIP belum diatur owner. Fitur VIP belum menerima order atau pembayaran.'}`,fetchImpl,backMenu())};}
    if(action==='buy')return{ignored:false,command:command.name,awaited:await sendText(token,chatId,'Pilih jenis bot sesuai pilihanmu 💕',fetchImpl,buttons([[{text:'Bot Telegram',callback:'buy:plan:telegram'},{text:'Bot WA',callback:'buy:plan:whatsapp'}],[{text:'⬅️ Menu utama',callback:'menu:home'}]]))};
  }
  if(message.photo||message.document){const proof=await handlePaymentProof(message,update,{env,fetchImpl,token,startedAt});if(proof)return{ignored:false};}
  if(text&&!command){const flow=await completeTextFlow(message,update,{env,fetchImpl,token,startedAt});if(flow)return{ignored:false};}
  await sendText(token,message.chat.id,'Menu toko: kirim /menu, !menu, atau .menu. Batalkan langkah dengan /cancel. Tombol di bawah juga bisa ditekan.',fetchImpl,mainMenuKeyboard());return{ignored:false};
}
export async function startStoreTelegramPolling({env=process.env,fetchImpl=fetch,logger=console,startedAt=Date.now()}={}){
 const token=env.TELEGRAM_STORE_BOT_TOKEN;if(!token)throw new Error('TELEGRAM_STORE_BOT_TOKEN wajib diisi.');
 const poller=createTelegramPoller({
  name:'store',token,env,fetchImpl,logger,allowedUpdates:['message','callback_query'],
  onUpdates:async update=>{
   try{await handleStoreTelegramUpdate(update,{env,fetchImpl,startedAt,logger});}
   catch(error){
    if(update?.callback_query?.id)await answerCallback(token,update.callback_query.id,fetchImpl,'Pesan diproses ulang nanti');
    const message=safeStoreError(error);
    const chatId=update?.message?.chat?.id ?? update?.callback_query?.from?.id;
    const ownerChat=String(env.OWNER_CHAT_ID||'').trim();
    if(chatId&&String(chatId)!==ownerChat)await sendText(token,chatId,`Pesan tidak dapat diproses: ${message}.`,fetchImpl).catch(()=>{});
    logger.error?.(`[telegram-store] update gagal: ${message}`);
   }
  },
 });
 activeStorePoller=poller;
 registerPoller(poller);
 const statusWriter=startPollerStatusWriter(poller,{env,logger});
 try{await poller.start();}
 finally{await statusWriter.stop().catch(()=>{});unregisterPoller('store');if(activeStorePoller===poller)activeStorePoller=null;}
 return poller.getStats();
}

export function getStoreTelegramPoller(){return activeStorePoller;}
