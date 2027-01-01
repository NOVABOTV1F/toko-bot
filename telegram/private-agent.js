import { aiKeySpec, listAIKeySlots } from '../bot/src/private-keys.js';
import { handleTelegramUpdate, sendTelegramMedia, sendTelegramMessage } from './agent.js';
import { addStoreBalance, adminStoreLists, getAvailableStoreStock, moneyIDR, reviewStoreDeposit, reviewStoreOrder, reviewStoreTransfer, setStoreStock, storeOrderInfo, STORE_PLANS, STORE_TIERS } from './store-state.js';
import { queueStatusReport } from '../bot/src/queue-report.js';
import { parseCommand } from './command-text.js';
import { mediaReadiness, formatMediaReadiness } from '../bot/src/media-readiness.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listWhatsAppMediaUsers, setWhatsAppMediaUserStatus } from '../bot/src/whatsapp-registration.js';
import { applyCodeProposal, getOwnerCodeAudit, listEditableProjectFiles, proposeCodeChange, readCodeFile, requestCodeRollback, rollbackCodeChange, showCodeProposal } from './owner-code-agent.js';
import { getCustomerAISettings, updateCustomerAISettings } from '../bot/src/customer-ai-policy.js';
import { createTelegramPoller, pollingSettings } from './polling-loop.js';
import { listPollerStats, pollerStatusDir, readPollerStatus } from './poller-registry.js';
import { registerPoller, unregisterPoller, startPollerStatusWriter } from './poller-registry.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pendingWhatsAppAccess = new Map();
const pendingCodeRollback = new Map();
let activeOwnerPoller = null;

function commandParts(text) {
  // Prefix "/.", saja dulu; "!menu" dianggap teks biasa sehingga bot terlihat diem.
  const parsed = parseCommand(text);
  return parsed ? { name: parsed.name, args: parsed.args } : null;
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
  if (name === 'store-stock') {
    if (!args) {
      const rows = [];
      for (const [plan, planLabel] of Object.entries(STORE_PLANS)) {
        for (const [tier, item] of Object.entries(STORE_TIERS)) {
          const stock = await getAvailableStoreStock(plan, tier, { env });
          rows.push(`${plan}/${tier} · ${item.label}: ${stock.configured === null ? 'belum diatur' : `${stock.available} tersedia dari ${stock.configured}`}`);
        }
      }
      return reply(message.chat.id, `Stok katalog saat ini:\n${rows.join('\n')}\n\nUbah: /store-stock set <telegram|whatsapp> <free|standard|pro|ultra> <0–100000>. Angka 0 menutup stok paket. Perubahan tersimpan di data server, tidak mengubah linadigital.env; order yang sudah ada tidak dibatalkan.`, message, sendMessage);
    }
    const match = args.match(/^set\s+(telegram|whatsapp)\s+(free|standard|pro|ultra)\s+(\d+)$/i);
    if (!match) return reply(message.chat.id, 'Format: /store-stock set <telegram|whatsapp> <free|standard|pro|ultra> <0–100000>, atau /store-stock untuk melihat stok.', message, sendMessage);
    try {
      const [, plan, tier, quantity] = match;
      const result = await setStoreStock(plan.toLowerCase(), tier.toLowerCase(), Number(quantity), ownerId, { env });
      const current = await getAvailableStoreStock(result.plan, result.tier, { env });
      return reply(message.chat.id, `Stok ${result.plan}/${result.tier} diubah dari ${result.previous ?? 'belum diatur'} menjadi ${result.stock}. Tersedia sekarang: ${current.available}. Perubahan langsung berlaku untuk katalog/order baru; order yang sudah ada tidak dibatalkan.`, message, sendMessage);
    } catch (error) { return reply(message.chat.id, `Stok tidak diubah: ${error.message || 'gagal.'}`, message, sendMessage); }
  }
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
    if(verb==='approve') notice=`Order ${item.id} telah disetujui owner (pembayaran ditinjau manual). Status pemasangan: BELUM otomatis, provisioning bot customer belum tersedia; tim akan menghubungimu untuk pasang token/pairing lewat kanal aman.`;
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
// Hint privat diberi jeda per chat supaya tidak spam, tapi bot tetap kelihatan hidup.
const privateHints = new Map();
const HINT_INTERVAL_MS = 5 * 60 * 1000;
async function hintOnce(chatId, text, sendMessage, mark = {}) {
  const key = String(chatId);
  const last = privateHints.get(key) || 0;
  const nowMs = Number(typeof mark.now === 'function' ? mark.now() : Date.now());
  if (nowMs - last < HINT_INTERVAL_MS) return { ignored: true, reason: 'hint-throttled' };
  privateHints.set(key, nowMs);
  if (privateHints.size > 500) privateHints.delete([...privateHints.keys()][0]);
  const store = String(mark.storeUsername || '').replace(/[^A-Za-z0-9_]/g, '');
  const body = store ? `${text}\n\nBot toko: @${store}` : text;
  try {
    if (typeof sendMessage === 'function') await sendMessage(key, body, {});
  } catch (error) {
    loggerlessWarn(mark.logger, `hint privat gagal dikirim: ${String(error?.message || error).slice(0, 120)}`);
  }
  return { ignored: false, reason: 'private-boundary-hint' };
}
const loggerlessWarn = (logger, line) => { if (typeof logger?.warn === 'function') logger.warn(line); };

export async function handlePrivateTelegramUpdate(update, options = {}) {
  const { env = process.env, sendMessage, sendMedia, fetchImpl = fetch, now, coreHandler = handleTelegramUpdate, registrationRoot = PROJECT_ROOT, ownerCodeRoot = PROJECT_ROOT, customerAIPolicyRoot = PROJECT_ROOT, logger = console } = options;
  const message = update?.message;
  if (!message?.chat) return { ignored: true };
  const ownerId = String(env.OWNER_CHAT_ID || '');
  if (message.chat.type !== 'private') {
    // Bot owner memang tidak menjawab di grup; dicatat supaya tidak disalahpahami "diem total".
    logger?.debug?.('[telegram-owner] pesan diabaikan: bukan chat privat (desain owner-only).');
    return { ignored: true, reason: 'not-private' };
  }
  if (!ownerId) {
    logger?.error?.('[telegram-owner] OWNER_CHAT_ID kosong: bot owner menolak semua chat. Isi OWNER_CHAT_ID di linadigital.env lalu restart penuh.');
    return hintOnce(message.chat.id, 'Bot owner belum dikonfigurasi: OWNER_CHAT_ID di server kosong, jadi semua chat ditolak.\n\nUntuk beli bot, pakai bot toko dan kirim /menu.', sendMessage, { now, storeUsername: env.TELEGRAM_STORE_BOT_USERNAME || '', logger });
  }
  if (String(message.chat.id) !== ownerId || (message.from && String(message.from.id) !== ownerId)) {
    const tryingCommand = Boolean(parseCommand(String(message.text || message.caption || '')));
    if (!tryingCommand) {
      // Chat biasa dari orang asing tetap didiamkan (tanpa panggilan keluar), sesuai desain owner-only.
      logger?.debug?.('[telegram-owner] chat privat bukan owner: diabaikan tanpa balasan.');
      return { ignored: true, reason: 'not-owner' };
    }
    logger?.debug?.('[telegram-owner] perintah dari non-owner: dijawab dengan petunjuk bot toko.');
    return hintOnce(message.chat.id, 'Bot ini agent privat owner, jadi hanya owner yang terdaftar yang bisa memakai perintahnya.\n\nKalau kamu mau beli bot, buka bot toko lalu kirim /menu (atau !menu / .menu).', sendMessage, { now, storeUsername: env.TELEGRAM_STORE_BOT_USERNAME || '', logger });
  }

  const sourceText = String(message.text || message.caption || '').slice(0, 12000);
  const command = commandParts(sourceText);
  if (command) {
    const { name, args } = command;
    if (name === 'wa-pairing') return reply(message.chat.id, 'Pairing WhatsApp tidak dibuat atau dipantau lewat chat ini, dan aku tidak akan mengirim kode/QR ke Telegram. Jika owner sudah mengaktifkan WHATSAPP_ENABLED dan memasukkan PAIRING_NUMBER sendiri di Environment panel privat, mulai ulang layanan WhatsApp; kode sementara hanya dapat dilihat owner lewat tombol pairing di dashboard web HTTPS dan berlaku sekitar 1 menit. Jangan kirim nomor atau kode ke chat. Kalau belum muncul, cek konfigurasi privat dan status proses WhatsApp di panel.', message, sendMessage);
    if (name === 'status') {
      const candidatePort = Number(env.PORT || env.SERVER_PORT || 3000);
      let webStatus = 'tidak terjangkau';
      if (Number.isInteger(candidatePort) && candidatePort >= 1 && candidatePort <= 65535) {
        try {
          const response = await fetchImpl(`http://127.0.0.1:${candidatePort}/api/health`, { signal: AbortSignal.timeout(1500) });
          const data = await response.json().catch(() => ({}));
          webStatus = response.ok && data.ok === true ? 'terjangkau' : `HTTP ${response.status}`;
        } catch { webStatus = 'tidak terjangkau'; }
      } else webStatus = 'PORT tidak valid';
      const memoryMB = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
      const uptimeMin = Math.floor(process.uptime() / 60);
      let freeDisk = 'tidak tersedia';
      try {
        const disk = await fs.statfs(PROJECT_ROOT);
        freeDisk = `${(Number(disk.bavail) * Number(disk.bsize) / 1024 / 1024).toFixed(0)} MB`;
      } catch {}
      return reply(message.chat.id, `Status lokal owner-agent:\nWeb API: ${webStatus} (PORT ${Number.isInteger(candidatePort) ? candidatePort : 'invalid'})\nNode: ${process.versions.node} · uptime proses agent: ${uptimeMin} menit\nRAM proses agent: ${memoryMB} MB · ruang disk tersedia: ${freeDisk}\nIni tidak menguji Telegram polling, WhatsApp, AI, atau pengiriman media.`, message, sendMessage);
    }
    if (['diagnosa-telegram', 'diag-telegram', 'telegram-diag'].includes(name)) {
      const rows = await readPollerStatus({ env });
      const local = listPollerStats();
      const merged = new Map();
      for (const row of [...rows, ...local]) merged.set(row.name, { ...(merged.get(row.name) || {}), ...row });
      const lines = [...merged.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))).map(row => {
        const ago = row.lastSuccessAt ? Math.max(0, Math.round((Date.now() - Date.parse(row.lastSuccessAt)) / 1000)) : null;
        return [
          `• ${row.name === 'owner' ? 'bot owner' : 'bot toko'}${row.verifiedUsername ? ` @${row.verifiedUsername}` : ''}`,
          row.running ? 'hidup' : 'tidak aktif',
          `poll ok ${row.okPolls}`,
          `update ${row.updateCount}`,
          `gagal ${row.totalFailures}${row.consecutiveFailures ? ` (beruntun ${row.consecutiveFailures})` : ''}`,
          row.lastErrorKind ? `error terakhir ${row.lastErrorKind}${row.lastErrorCode ? ` ${row.lastErrorCode}` : ''}${row.lastHttpStatus ? ` HTTP ${row.lastHttpStatus}` : ''}${row.lastTelegramErrorCode ? ` TG ${row.lastTelegramErrorCode}` : ''}` : 'error terakhir tidak ada',
          ago === null ? 'belum pernah sukses' : `sukses ${ago}s lalu`,
          row.shortPollMode ? 'mode short-poll aktif' : 'mode long-poll',
        ].join(' · ');
      });
      const hints = [];
      for (const row of merged.values()) {
        if (row.lastErrorKind === 'dns') hints.push(`${row.name}: DNS gagal (ENOTFOUND/EAI_AGAIN). Set resolver di panel/container atau cek jaringan keluar, bukan token.`);
        if (row.lastErrorKind === 'connect' || row.lastErrorKind === 'proxy') hints.push(`${row.name}: koneksi keluar ke api.telegram.org ditolak/proxy. Pastikan port keluar 443 terbuka.`);
        if (row.lastErrorKind === 'tls') hints.push(`${row.name}: masalah sertifikat TLS. Jangan matikan verifikasi; perbaiki CA certificate di image server.`);
        if (row.lastHttpStatus === 409) hints.push(`${row.name}: 409 Conflict = ada proses/poller lain memakai token yang sama. Hentikan duplikasi (restart penuh dari panel, cek TELEGRAM_MODE=webhook).`);
        if (row.lastHttpStatus === 401 || row.lastTelegramErrorCode === 401) hints.push(`${row.name}: token ditolak Telegram. Ambil token baru dari @BotFather lalu isi ulang env tanpa mengirimnya ke chat.`);
        if (row.lastErrorKind === 'abort') hints.push(`${row.name}: permintaan dipotong timeout lokal. Turunkan TELEGRAM_POLL_TIMEOUT_SEC (contoh 20) bila proxy memutus socket idle.`);
      }
      const memoryMB = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
      const config = [
        `TELEGRAM_OWNER_BOT_TOKEN: ${env.TELEGRAM_OWNER_BOT_TOKEN ? 'terisi (format ' + (/^\d+:[A-Za-z0-9_-]{30,}$/.test(env.TELEGRAM_OWNER_BOT_TOKEN) ? 'valid' : 'invalid') + ')' : 'kosong'}`,
        `TELEGRAM_STORE_BOT_TOKEN: ${env.TELEGRAM_STORE_BOT_TOKEN ? 'terisi (format ' + (/^\d+:[A-Za-z0-9_-]{30,}$/.test(env.TELEGRAM_STORE_BOT_TOKEN) ? 'valid' : 'invalid') + ')' : 'kosong'}`,
        `OWNER_CHAT_ID: ${/^-?\d{1,20}$/.test(String(env.OWNER_CHAT_ID || '')) ? 'numerik valid' : (env.OWNER_CHAT_ID ? 'bukan numerik' : 'kosong')}`,
        `mode: owner=${env.TELEGRAM_MODE || 'polling'}, toko=${env.TELEGRAM_STORE_MODE || 'polling'}`,
        `long-poll ${pollingSettings(env).timeoutSec}s, degradasi setelah ${pollingSettings(env).degradeAfterFailures} kegagalan, status file ${pollerStatusDir(env)}`,
      ];
      return reply(message.chat.id, [
        'DIAGNOSA TELEGRAM (aman, tanpa token)',
        lines.length ? lines.join('\n') : 'Belum ada status poller tersimpan. Jalankan `npm start` lalu kirim lagi perintah ini.',
        '',
        'Konfigurasi proses ini:',
        config.join('\n'),
        `RAM proses agent: ${memoryMB} MB`,
        '',
        hints.length ? `Kemungkinan penyebab:\n${[...new Set(hints)].join('\n')}` : 'Tidak ada pola kegagalan yang tercatat. Bila masih "fetch failed", jalankan: node scripts/telegram-network-check.js',
      ].join('\n'), message, sendMessage);
    }
    if (name === 'customer-ai') {
      try {
        if (!args) {
          const settings = await getCustomerAISettings({ env, root: customerAIPolicyRoot });
          return reply(message.chat.id, `Pengaturan AI pelanggan: ${settings.enabled ? 'aktif' : 'nonaktif'} · ${settings.dailyLimit} permintaan per user per hari (maksimal 20).\nGunakan /customer-ai on, /customer-ai off, atau /customer-ai limit <1–20>. Limit berlaku di bot WhatsApp; permintaan disimpan dengan ID samaran, bukan nomor telepon.`, message, sendMessage);
        }
        const [action, value] = args.toLowerCase().split(/\s+/, 2);
        let settings;
        if (action === 'on' && !value) settings = await updateCustomerAISettings({ enabled: true }, { env, root: customerAIPolicyRoot });
        else if (action === 'off' && !value) settings = await updateCustomerAISettings({ enabled: false }, { env, root: customerAIPolicyRoot });
        else if (action === 'limit' && value) settings = await updateCustomerAISettings({ dailyLimit: Number(value) }, { env, root: customerAIPolicyRoot });
        else return reply(message.chat.id, 'Format: /customer-ai, /customer-ai on, /customer-ai off, atau /customer-ai limit <1–20>.', message, sendMessage);
        return reply(message.chat.id, `Pengaturan pelanggan tersimpan: ${settings.enabled ? 'aktif' : 'nonaktif'} · ${settings.dailyLimit} permintaan per user per hari.`, message, sendMessage);
      } catch (error) { return reply(message.chat.id, `Pengaturan AI pelanggan tidak berubah: ${error.message || 'gagal menyimpan.'}`, message, sendMessage); }
    }
    if (name === 'capabilities') return reply(message.chat.id, 'KEMAMPUAN AGENT OWNER PRIVAT\nAI chat: /ai; provider v1 Gemini, v2 Groq, v3 OpenRouter hanya backend. Riset: /search, /ytmch (kolase thumbnail + tautan YouTube), /ytmusicsearch. Media: /play, /mp3, /tt, /brat, /bratpjg, /hd, /hdv, /sa, /genefoto (tergantung tool/koneksi/konfigurasi). Utilitas dan game: /ping, /status, /infocuaca, /artikan, /kamus, /math, game lokal. Owner: stok dan tinjau order/deposit/transfer toko (/store-stock, /store-orders, /acc, /dld, /store-approve-order, /store-reject-order, /store-activate-order), tambah saldo manual /addsaldo (maks Rp1.000.000, hanya user yang pernah /start), akses media WA, kebijakan AI pelanggan, status antrean /antrean, dan diagnostik downloader /mediacek. Approved order BELUM berarti bot customer terpasang: provisioning otomatis belum tersedia. Code-agent: baca source aman dan usulkan patch satu file; perubahan baru berlaku setelah konfirmasi eksplisit, backup, dan tes, dengan rollback jika tes gagal. Batas: hanya DM owner, tanpa shell bebas, deploy/push/restart otomatis, atau akses panel provider. Aktivasi order belum memasang bot otomatis. Jangan kirim secret lewat chat.', message, sendMessage);
    if (name === 'code-help') return reply(message.chat.id, 'Code-agent owner-only: /code-files, /code-read <path>, /code-fix <path> <bug/perubahan>, /code-show <ID>, /code-apply <ID>, /code-rollback <backupID> lalu /code-confirm-rollback <backupID>, /code-audit. Source aman yang dibaca /code-fix dikirim ke AI owner setelah pola rahasia disamarkan. Patch satu file source pada satu waktu, hanya project root, backup otomatis, test otomatis, rollback jika test gagal. Test file, env/secret, package/dependency, database/media/auth tidak bisa diedit. Tidak ada shell bebas, deploy, commit, push, atau restart otomatis.', message, sendMessage);
    if (name === 'code-files') {
      try { const files = await listEditableProjectFiles({ root: ownerCodeRoot }); return reply(message.chat.id, `Source yang bisa dipilih (${files.length} terdaftar):\n${files.join('\n')}\n\nTest file boleh dibaca, tidak bisa diedit.`, message, sendMessage); }
      catch { return reply(message.chat.id, 'Daftar source tidak tersedia.', message, sendMessage); }
    }
    if (name === 'code-read') {
      if (!args) return reply(message.chat.id, 'Format: /code-read <path relatif, contoh telegram/agent.js>.', message, sendMessage);
      try { const file = await readCodeFile(args, { root: ownerCodeRoot }); return reply(message.chat.id, `Source ${file.path}${file.truncated ? ' (dipotong)' : ''}:\n\`\`\`js\n${file.content}\n\`\`\``, message, sendMessage); }
      catch (error) { return reply(message.chat.id, error.message || 'File tidak dapat dibaca.', message, sendMessage); }
    }
    if (name === 'code-fix') {
      const match = args.match(/^(\S+)\s+([\s\S]+)$/);
      if (!match) return reply(message.chat.id, 'Format: /code-fix <path> <jelaskan bug/perubahan>. AI hanya menyiapkan patch, belum mengubah file.', message, sendMessage);
      try { const proposal = await proposeCodeChange(match[1], match[2], { root: ownerCodeRoot, env }); return reply(message.chat.id, `Proposal ${proposal.id} siap untuk ${proposal.path} (${proposal.oldLines} baris lama → ${proposal.newLines} baris baru). File belum diubah. Periksa dulu dengan /code-show ${proposal.id}; terapkan hanya dengan /code-apply ${proposal.id} dalam 30 menit.`, message, sendMessage); }
      catch (error) { return reply(message.chat.id, `Proposal tidak dibuat: ${error.message || 'AI tidak menghasilkan patch aman.'}`, message, sendMessage); }
    }
    if (name === 'code-show') {
      try { const proposal = await showCodeProposal(args, { root: ownerCodeRoot }); return reply(message.chat.id, `Proposal ${proposal.id} · ${proposal.path} · belum diterapkan:\n\`\`\`diff\n${proposal.diff}\n\`\`\`\nJika perubahan benar, kirim /code-apply ${proposal.id}.`, message, sendMessage); }
      catch (error) { return reply(message.chat.id, error.message || 'Proposal tidak tersedia.', message, sendMessage); }
    }
    if (name === 'code-apply') {
      try {
        const result = await applyCodeProposal(args, { root: ownerCodeRoot });
        if (result.applied) return reply(message.chat.id, `Perubahan ${result.path} diterapkan; ${result.test.summary} Backup ${result.backupId}. Source tersimpan di disk saja, proses bot belum direstart/deploy. Periksa hasil, lalu restart manual dari panel bila memang disetujui.`, message, sendMessage);
        return reply(message.chat.id, `Test gagal; perubahan ${result.path} otomatis di-rollback. ${result.test.summary} Backup ${result.backupId} tetap disimpan.`, message, sendMessage);
      } catch (error) { return reply(message.chat.id, `Tidak ada perubahan diterapkan: ${error.message || 'gagal.'}`, message, sendMessage); }
    }
    if (name === 'code-rollback') {
      try {
        const backup = await requestCodeRollback(args, { root: ownerCodeRoot });
        pendingCodeRollback.set(ownerId, { backupId: backup.backupId, expiresAt: Date.now() + 120000 });
        return reply(message.chat.id, `Akan mengembalikan ${backup.path} ke backup ${backup.backupId}; backup kondisi sekarang juga akan disimpan dan test dijalankan. Untuk menyetujui dalam 2 menit, kirim /code-confirm-rollback ${backup.backupId}.`, message, sendMessage);
      } catch (error) { return reply(message.chat.id, error.message || 'Rollback tidak disiapkan.', message, sendMessage); }
    }
    if (name === 'code-confirm-rollback') {
      const backupId = args.split(/\s+/)[0] || '';
      const pending = pendingCodeRollback.get(ownerId);
      if (!pending || pending.expiresAt < Date.now() || pending.backupId !== backupId.toLowerCase()) {
        pendingCodeRollback.delete(ownerId);
        return reply(message.chat.id, 'Konfirmasi rollback tidak cocok atau kedaluwarsa. Mulai lagi dengan /code-rollback <backupID>.', message, sendMessage);
      }
      pendingCodeRollback.delete(ownerId);
      try {
        const result = await rollbackCodeChange(backupId, { root: ownerCodeRoot });
        return reply(message.chat.id, result.rolledBack ? `Rollback ${result.path} lulus test. Kondisi sebelumnya tetap punya backup ${result.replacementBackupId}. Proses aktif tidak direstart. ${result.test.summary}` : `Rollback dibatalkan otomatis karena test gagal; perubahan sebelum rollback dipulihkan. ${result.test.summary}`, message, sendMessage);
      } catch (error) { return reply(message.chat.id, `Rollback tidak dilakukan: ${error.message || 'gagal.'}`, message, sendMessage); }
    }
    if (name === 'code-audit') {
      try { const rows = await getOwnerCodeAudit({ root: ownerCodeRoot, limit: 20 }); const lines = rows.map(row => `${row.at} · ${row.action} · ${row.path || '-'}${row.backupId ? ` · backup ${row.backupId}` : ''}${row.test ? ` · test ${row.test}` : ''}`); return reply(message.chat.id, `Audit code-agent (maks. 20):\n${lines.length ? lines.join('\n') : 'Belum ada perubahan.'}`, message, sendMessage); }
      catch { return reply(message.chat.id, 'Audit code-agent tidak dapat dibaca; tindakan code diblokir jika audit rusak.', message, sendMessage); }
    }
    if (name === 'wa-users' || name === 'wa-audit') {
      try {
        const registry = await listWhatsAppMediaUsers({ root: registrationRoot, limit: 40 });
        const rows = name === 'wa-users' ? registry.users.map(user => `${user.id} · ${user.status} · ${user.registeredAt}`) : registry.audit.map(row => `${row.action} · ${row.userId} · ${row.createdAt}`);
        const title = name === 'wa-users' ? 'Pengguna WhatsApp media (ID samaran, tanpa nomor):' : 'Audit akses WhatsApp media (tidak termasuk log aplikasi/server):';
        return reply(message.chat.id, `${title}\n${rows.length ? rows.join('\n') : 'Belum ada catatan.'}`, message, sendMessage);
      } catch { return reply(message.chat.id, 'Data akses WhatsApp belum dapat dibaca; tidak ada nomor yang ditampilkan.', message, sendMessage); }
    }
    if (name === 'wa-revoke' || name === 'wa-restore') {
      const id = args.split(/\s+/)[0] || '';
      if (!id) return reply(message.chat.id, `Format: /${name} <ID dari /wa-users>`, message, sendMessage);
      try {
        const registry = await listWhatsAppMediaUsers({ root: registrationRoot, limit: 100 });
        const user = registry.users.find(row => row.id === id.toLowerCase());
        if (!user) return reply(message.chat.id, 'ID tidak ditemukan di /wa-users.', message, sendMessage);
        const action = name === 'wa-revoke' ? 'revoked' : 'active';
        pendingWhatsAppAccess.set(ownerId, { id: user.id, status: action, expiresAt: Date.now() + 120000 });
        return reply(message.chat.id, `Konfirmasi ${action === 'revoked' ? 'pencabutan' : 'pemulihan'} akses media untuk ID ${user.id}: kirim /wa-confirm ${user.id} dalam 2 menit. Tidak ada nomor telepon yang ditampilkan.`, message, sendMessage);
      } catch (error) { return reply(message.chat.id, error.message || 'Tindakan tidak dapat disiapkan.', message, sendMessage); }
    }
    if (name === 'wa-confirm') {
      const id = args.split(/\s+/)[0] || '';
      const pending = pendingWhatsAppAccess.get(ownerId);
      if (!pending || pending.expiresAt < Date.now() || id.toLowerCase() !== pending.id) {
        pendingWhatsAppAccess.delete(ownerId);
        return reply(message.chat.id, 'Konfirmasi tidak cocok atau sudah kedaluwarsa. Mulai lagi dengan /wa-revoke atau /wa-restore.', message, sendMessage);
      }
      try {
        const result = await setWhatsAppMediaUserStatus(pending.id, pending.status, ownerId, { env, root: registrationRoot, ...(now ? { now: now().toISOString() } : {}) });
        pendingWhatsAppAccess.delete(ownerId);
        return reply(message.chat.id, `${result.changed ? 'Selesai' : 'Tidak ada perubahan'}: akses media ID ${result.id} sekarang ${result.status}.`, message, sendMessage);
      } catch (error) { return reply(message.chat.id, error.message || 'Perubahan akses gagal.', message, sendMessage); }
    }
    if (name === 'addsaldo') {
      const parts = args.split(/\s+/).filter(Boolean);
      if (parts.length < 2) return reply(message.chat.id, 'Format: /addsaldo <ID Telegram user> <nominal> [alasan]\nContoh: /addsaldo 123456789 25000 bonus event\nCatatan: memakai "/addsaldo" karena Telegram tidak menerima tanda "+" pada nama perintah (bukan /+saldo). Maksimal Rp1.000.000 per perintah, hanya untuk user yang pernah mengirim /start ke bot toko.', message, sendMessage);
      try {
        const result = await addStoreBalance(parts[0], parts[1], ownerId, { env, reason: parts.slice(2).join(' ') });
        await sendCustomerNotice(env, result.userId, `Saldo kamu ditambah ${moneyIDR(result.added)} oleh owner. Saldo sekarang ${moneyIDR(result.balance)}.`, fetchImpl);
        return reply(message.chat.id, `Saldo ${result.userId}: ${moneyIDR(result.previous)} → ${moneyIDR(result.balance)} (+${moneyIDR(result.added)}).\nAlasan: ${result.note}\nRef ledger: ${result.ref} (tertulis di auditLog).`, message, sendMessage);
      } catch (error) { return reply(message.chat.id, `Saldo tidak diubah: ${error.message || 'gagal.'}`, message, sendMessage); }
    }
    if (name === 'antrean' || name === 'queue' || name === 'antrian') {
      try { return reply(message.chat.id, `STATUS ANTREAN JOB BERAT\n\n${await queueStatusReport({ env, channel: 'telegram' })}`, message, sendMessage); }
      catch (error) { return reply(message.chat.id, `Status antrean tidak terbaca: ${error.message || 'gagal.'}`, message, sendMessage); }
    }
    if (name === 'mediacek' || name === 'cekmedia') {
      try {
        const report = await mediaReadiness({ env, channel: 'telegram' });
        return reply(message.chat.id, `${formatMediaReadiness(report)}\n\nCatatan: diagnostik ini hanya membaca ketersediaan tool/limit, tidak mengirim token atau isi environment.`, message, sendMessage);
      } catch (error) { return reply(message.chat.id, `Diagnostik media gagal: ${error.message || 'gagal.'}`, message, sendMessage); }
    }
    if (name === 'acc' || name === 'dld') {
      if (!args) {
        const all = await adminStoreLists({ env });
        const rows = all.orders.map(o => `${o.id} · ${o.userId} · ${o.plan}/${o.tier} ${o.days}h · ${moneyIDR(o.priceIDR)} · ${o.paymentMethod} · ${o.status}`);
        return reply(message.chat.id, `${name === 'acc' ? 'Setujui' : 'Tolak'}: /${name} <OrderID> [catatan]\nOrder yang menunggu:\n${rows.length ? rows.join('\n') : 'Tidak ada.'}`, message, sendMessage);
      }
      const [targetId, ...rest] = args.split(/\s+/);
      const note = rest.join(' ').replace(/[\r\n]+/g, ' ').slice(0, 120);
      try {
        const result = await reviewStoreOrder(targetId, name === 'acc' ? 'approve' : 'reject', ownerId, { env });
        const item = result.order;
        if (!result.changed) return reply(message.chat.id, `${item.id} tidak berubah. Status: ${item.status}.`, message, sendMessage);
        const customerText = name === 'acc'
          ? `Order ${item.id} (${item.plan}/${item.tier} ${item.days}h · ${moneyIDR(item.priceIDR)}) disetujui owner.\nPENTING: disetujui belum berarti bot customer sudah terpasang. Pemasangan bot kamu masih perlu data token WhatsApp/pairing yang dikirim lewat kanal aman owner (bukan chat biasa), dan provisioning otomatis BELUM tersedia. Hubungi support untuk pemasangan manual.`
          : `Order ${item.id} ditolak owner${note ? `. Catatan: ${note}` : '.'}\nJika kamu sudah transfer, simpan bukti bayar dan hubungi support untuk pemeriksaan/refund manual.`;
        await sendCustomerNotice(env, item.userId, customerText, fetchImpl);
        return reply(message.chat.id, `${item.id}: ${item.status} (${item.paymentMethod} · ${moneyIDR(item.priceIDR)}).${name === 'acc'
          ? '\nStatus aktivasi: BELUM otomatis. Perintah /store-activate-order hanya menandai aktif manual setelah kamu benar-benar memasang bot customer.'
          : note ? `\nCatatan: ${note}` : ''}\nPemberitahuan customer: ${env.TELEGRAM_STORE_BOT_TOKEN ? 'dicoba kirim' : 'tidak dikirim (TELEGRAM_STORE_BOT_TOKEN kosong)'}.`, message, sendMessage);
      } catch (error) { return reply(message.chat.id, `Order tidak diubah: ${error.message || 'gagal.'}`, message, sendMessage); }
    }
    if (name.startsWith('store-')) { const handled = await storeAdminCommand(command, message, {env,sendMessage,fetchImpl}); if (handled) return handled; }
    if (name === 'menu' || name === 'help' || name === 'start') return reply(message.chat.id, `TOKO DIGITAL LINA · AGENT OWNER PRIVAT\nAI: /ai\nOwner: /o, /keys, /addkey-v1-2, /usekey-v1-1, /useprovider-v1, /useprovider-auto\nPemetaan: v1 Gemini, v2 Groq, v3 OpenRouter\nMedia: /play, /mp3, /tt, /hd, /hdv, /sa, /brat, /bratpjg, /genefoto\nPencarian: /search, /ytmch, /ytmusicsearch\nKemampuan dan batas nyata: /capabilities\nUtilitas: /ping, /infocuaca, /artikan, /kamus, /math\n\nAgent hanya membalas DM owner. Status: /status. Akses media WA: /wa-users, /wa-audit, /wa-revoke, /wa-restore, lalu /wa-confirm <ID>. Toko: /store-stock, /store-orders, /acc <ID>, /dld <ID>, /addsaldo <ID> <nominal>. Operasional: /antrean, /mediacek. Pairing WhatsApp: /wa-pairing (kode hanya di dashboard owner HTTPS, tidak lewat chat). Code-agent owner-only: /code-help, /code-files, /code-read, /code-fix, /code-show, /code-apply, /code-rollback + /code-confirm-rollback, /code-audit. AI pelanggan: /customer-ai, /customer-ai on/off, /customer-ai limit <1–20>.\nToko: /store-stock, /store-stock set <telegram|whatsapp> <free|standard|pro|ultra> <0–100000>, /store-orders, /store-deposits, /store-transfers, /store-proof, /store-approve-order, /store-activate-order, /store-reject-order, /store-approve-deposit, /store-reject-deposit, /store-approve-transfer, /store-reject-transfer. Key diisi hanya melalui Environment panel/linadigital.env privat; jangan kirim secret lewat chat.`, message, sendMessage);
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
    if (name === 'aim' || name === 'aic') return reply(message.chat.id, 'Untuk AI chat owner gunakan /ai <pertanyaan>. v1 Gemini, v2 Groq, dan v3 OpenRouter hanyalah pilihan backend AI, bukan batas kemampuan agent. Lihat /capabilities atau /menu untuk perintah nyata dan batasnya.', message, sendMessage);
  }

  const mentionsWhatsApp = /\b(?:whatsapp|wa)\b/i.test(sourceText);
  const includesPhoneLikeNumber = /\+?\d[\d\s().-]{7,}\d/.test(sourceText);
  const asksWhatsAppPairing = mentionsWhatsApp && (includesPhoneLikeNumber || /\b(?:pair(?:ing)?|kode|code|pantau|monitor|generate|tarik|kirim|tautkan|linked devices|perangkat tertaut)\b/i.test(sourceText));
  if (!command && asksWhatsAppPairing) return reply(message.chat.id, 'Aku tidak bisa memantau sesi WA atau menarik/mengirim kode pairing dari chat. Jangan kirim nomor, QR, atau kode ke Telegram. Pairing harus dimulai oleh proses WhatsApp server yang dikonfigurasi owner; kalau kode berhasil dibuat, bukanya sendiri lewat tombol pairing di dashboard web HTTPS owner (berlaku sekitar 1 menit). Detail: /wa-pairing.', message, sendMessage);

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

export async function startPrivateTelegramPolling({ env = process.env, fetchImpl = fetch, logger = console, stopAfterMs = 0 } = {}) {
  const token = env.TELEGRAM_OWNER_BOT_TOKEN;
  if (!token || !env.OWNER_CHAT_ID) throw new Error('TELEGRAM_OWNER_BOT_TOKEN dan OWNER_CHAT_ID wajib diisi.');
  const poller = createTelegramPoller({
    name: 'owner',
    token,
    env,
    fetchImpl,
    logger,
    allowedUpdates: ['message'],
    onUpdates: async update => {
      await handlePrivateTelegramUpdate(update, {
        env, fetchImpl,
        sendMessage: (id, text, opts) => sendTelegramMessage(token, id, text, fetchImpl, opts),
        sendMedia: (id, file) => sendTelegramMedia(token, id, file, fetchImpl),
      });
    },
  });
  activeOwnerPoller = poller;
  registerPoller(poller);
  const statusWriter = startPollerStatusWriter(poller, { env, logger });
  if (stopAfterMs > 0) setTimeout(() => { poller.stop().catch(() => {}); }, stopAfterMs).unref?.();
  try {
    await poller.start();
  } finally {
    await statusWriter.stop().catch(() => {});
    unregisterPoller('owner');
    if (activeOwnerPoller === poller) activeOwnerPoller = null;
  }
  return poller.getStats();
}

export function getPrivateTelegramPoller() {
  return activeOwnerPoller;
}

export { sendTelegramMedia, sendTelegramMessage };
