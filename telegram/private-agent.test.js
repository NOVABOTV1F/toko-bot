import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePrivateTelegramUpdate } from './private-agent.js';

const update = (text, { chatId = 11, type = 'private', userId = chatId } = {}) => ({ message: { text, chat: { id: chatId, type }, from: { id: userId }, message_id: 7 } });

test('private Telegram agent menolak non-owner: chat biasa diam, perintah diarahkan ke bot toko tanpa membocorkan ID owner', async () => {
  const sends = [];
  const options = extra => ({
    env: { OWNER_CHAT_ID: '11' },
    sendMessage: (chatId, text) => { sends.push({ chatId: String(chatId), text }); },
    coreHandler: () => { throw new Error('coreHandler tidak boleh dipanggil untuk non-owner'); },
    ...extra,
  });
  // Chat biasa dari orang asing: diam total, tanpa panggilan keluar.
  const plain = await handlePrivateTelegramUpdate(update('halo kak', { chatId: 1201 }), options());
  assert.equal(plain.ignored, true); assert.equal(sends.length, 0);
  // Grup: selalu diam, walaupun isinya perintah.
  const group = await handlePrivateTelegramUpdate(update('/keys', { chatId: -100, type: 'supergroup', userId: 11 }), options());
  assert.equal(group.ignored, true); assert.equal(sends.length, 0);
  // Non-owner yang mencoba perintah tetap diberi petunjuk (bot tidak "diem total"), cukup sekali per 5 menit.
  const hint = await handlePrivateTelegramUpdate(update('/keys', { chatId: 1202 }), options());
  assert.equal(hint.ignored, false); assert.equal(hint.reason, 'private-boundary-hint');
  assert.equal(sends.length, 1);
  assert.doesNotMatch(sends[0].text, /\b11\b/, 'ID owner tidak boleh muncul di petunjuk');
  assert.match(sends[0].text, /bot toko/);
  const again = await handlePrivateTelegramUpdate(update('/keys', { chatId: 1202 }), options());
  assert.equal(again.reason, 'hint-throttled'); assert.equal(sends.length, 1);
});

test('bot owner menjelaskan konfigurasi OWNER_CHAT_ID kosong tanpa menampilkan nilai rahasia', async () => {
  const sends = [];
  const result = await handlePrivateTelegramUpdate(update('/menu', { chatId: 1203 }), {
    env: { OWNER_CHAT_ID: '', TELEGRAM_STORE_BOT_USERNAME: 'NILADIGITAL_bot' },
    sendMessage: (chatId, text) => { sends.push(text); },
    coreHandler: () => { throw new Error('agent inti tidak boleh jalan tanpa OWNER_CHAT_ID'); },
  });
  assert.equal(result.ignored, false);
  assert.match(sends[0], /OWNER_CHAT_ID/);
  assert.match(sends[0], /NILADIGITAL_bot/);
});

test('owner key list uses v1/v2/v3 aliases but never prints values', async () => {
  const result = await handlePrivateTelegramUpdate(update('/keys'), { env: { OWNER_CHAT_ID: '11', AI_GEMINI_KEY_1: 'private-secret-value-12345' } });
  assert.match(result.answer, /v1-1.*AI_GEMINI_KEY_1/s);
  assert.match(result.answer, /v2-1.*AI_GROQ_KEY_1/s);
  assert.match(result.answer, /v3-1.*AI_OPENROUTER_KEY_1/s);
  assert.doesNotMatch(result.answer, /private-secret-value-12345/);
});

test('addkey slot helper only returns the environment name and refuses secret values', async () => {
  const env = { OWNER_CHAT_ID: '11' };
  const lookup = await handlePrivateTelegramUpdate(update('/addkey-v1-2'), { env });
  assert.match(lookup.answer, /v1-2.*AI_GEMINI_KEY_2.*masih kosong/s);
  const refused = await handlePrivateTelegramUpdate(update('/addkey-v1-2 fake-secret-string-123456'), { env });
  assert.match(refused.answer, /Secret tidak boleh dikirim/);
  assert.doesNotMatch(refused.answer, /fake-secret-string-123456/);
});

test('slot and provider shorthand is translated to the existing numeric command handler', async () => {
  const seen = [];
  const coreHandler = async (event, options) => { seen.push({ text: event.message.text, privateEnv: options.env }); return { ignored: false, answer: 'OK' }; };
  await handlePrivateTelegramUpdate(update('/usekey-v2-3'), { env: { OWNER_CHAT_ID: '11', RESEARCH_CHANNEL_ID: '-1001' }, coreHandler });
  await handlePrivateTelegramUpdate(update('/useprovider-v3'), { env: { OWNER_CHAT_ID: '11' }, coreHandler });
  assert.deepEqual(seen.map(x => x.text), ['/usekey-2-3', '/useprovider-3']);
  assert.equal(Object.hasOwn(seen[0].privateEnv, 'RESEARCH_CHANNEL_ID'), false);
});

test('legacy fourth-provider commands explain that provider slots are not agent capability limits', async () => {
  let core = 0;
  const result = await handlePrivateTelegramUpdate(update('/aim hi'), { env: { OWNER_CHAT_ID: '11', DKEY_API_KEY: 'must-not-be-used' }, coreHandler: () => { core++; } });
  assert.match(result.answer, /bukan batas kemampuan agent/i);
  assert.match(result.answer, /capabilities/i);
  assert.equal(core, 0);
  assert.doesNotMatch(result.answer, /must-not-be-used/);
});

test('private owner menu does not expose customer or group controls', async () => {
  const result = await handlePrivateTelegramUpdate(update('/menu'), { env: { OWNER_CHAT_ID: '11' } });
  assert.match(result.answer, /agent owner privat/i);
  assert.match(result.answer, /\/capabilities/);
  assert.match(result.answer, /v1 Gemini, v2 Groq, v3 OpenRouter/i);
  assert.doesNotMatch(result.answer, /\/aim|\/aic|\/nolink|\/open\b/);
});

test('owner store approval and activation notify only through customer bot without token instructions in chat', async (t) => {
  const fs = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  const { claimStoreOrderPayment, createStoreOrder, touchStoreUser } = await import('./store-state.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'nila-owner-store-')); t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const env={OWNER_CHAT_ID:'11',TELEGRAM_STORE_BOT_TOKEN:'customer-bot-token',TELEGRAM_STORE_DATA_PATH:path.join(dir,'store.json'),STORE_PRICING_ENABLED:'1',STORE_DURATION_PRICES_JSON:'{"telegram":{"standard":{"25":8129}}}',STORE_STOCK_JSON:'{"telegram":{"standard":1}}',STORE_DANA_PHONE:'081234567890'};
  await touchStoreUser({id:'22',first_name:'Buyer'},{env,updateId:'start-22',isStart:true});
  const {order}=await createStoreOrder({userId:'22',plan:'telegram',tier:'standard',days:25,paymentMethod:'DANA',updateId:'test-order',env});
  await claimStoreOrderPayment(order.id,'22','claim-order',{env});
  const customerMessages=[];const replies=[];
  const fetchImpl=async(url,init)=>{customerMessages.push({url:String(url),body:JSON.parse(init.body)});return{ok:true,json:async()=>({ok:true})};};
  const ownerMessage={message_id:5,chat:{id:11,type:'private'},from:{id:11},text:`/store-approve-order ${order.id}`};
  const approved=await handlePrivateTelegramUpdate({message:ownerMessage},{env,fetchImpl,sendMessage:async(id,text)=>replies.push({id,text})});
  assert.match(approved.answer,/disetujui_manual/);assert.equal(customerMessages.length,1);assert.equal(customerMessages[0].body.chat_id,'22');assert.match(customerMessages[0].body.text,/ditinjau manual/);
  const activated=await handlePrivateTelegramUpdate({message:{...ownerMessage,message_id:6,text:`/store-activate-order ${order.id}`}},{env,fetchImpl,sendMessage:async(id,text)=>replies.push({id,text})});
  assert.match(activated.answer,/aktif_manual/);assert.equal(customerMessages.length,2);assert.match(customerMessages[1].body.text,/@BotFather/);assert.match(customerMessages[1].body.text,/jangan kirim ke chat/);assert.doesNotMatch(customerMessages[1].body.text,/TELEGRAM_STORE_BOT_TOKEN/);
});

test('private owner status probes only local web health and does not reveal env secrets', async () => {
  const calls = [];
  const result = await handlePrivateTelegramUpdate(update('/status'), {
    env: { OWNER_CHAT_ID: '11', PORT: '28131', API_KEY: 'secret-must-not-appear' },
    fetchImpl: async url => { calls.push(String(url)); return { ok: true, status: 200, json: async () => ({ ok: true }) }; },
  });
  assert.deepEqual(calls, ['http://127.0.0.1:28131/api/health']);
  assert.match(result.answer, /Web API: terjangkau/);
  assert.match(result.answer, /RAM proses agent/);
  assert.doesNotMatch(result.answer, /secret-must-not-appear|API_KEY/);
  assert.match(result.answer, /tidak menguji Telegram polling/);
});

test('WhatsApp media access listing hides phone numbers and requires explicit owner confirmation to revoke/restore', async t => {
  const fs = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  const { registerWhatsAppMediaUser, isWhatsAppMediaUserActive } = await import('../bot/src/whatsapp-registration.js');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-owner-wa-access-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const phone = '6281234567890', user = await registerWhatsAppMediaUser(phone, { root });
  const env = { OWNER_CHAT_ID: '11' };
  const listing = await handlePrivateTelegramUpdate(update('/wa-users'), { env, registrationRoot: root });
  assert.match(listing.answer, new RegExp(user.id));
  assert.doesNotMatch(listing.answer, new RegExp(phone));
  const prompt = await handlePrivateTelegramUpdate(update(`/wa-revoke ${user.id}`), { env, registrationRoot: root });
  assert.match(prompt.answer, /Konfirmasi pencabutan/);
  assert.equal(await isWhatsAppMediaUserActive(phone, { root }), true);
  const revoked = await handlePrivateTelegramUpdate(update(`/wa-confirm ${user.id}`), { env, registrationRoot: root });
  assert.match(revoked.answer, /akses media ID .* sekarang revoked/);
  assert.equal(await isWhatsAppMediaUserActive(phone, { root }), false);
  await handlePrivateTelegramUpdate(update(`/wa-restore ${user.id}`), { env, registrationRoot: root });
  const restored = await handlePrivateTelegramUpdate(update(`/wa-confirm ${user.id}`), { env, registrationRoot: root });
  assert.match(restored.answer, /sekarang active/);
  assert.equal(await isWhatsAppMediaUserActive(phone, { root }), true);
});

test('owner-only customer AI settings can be toggled and limited from the private agent', async t => {
  const fs = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-owner-ai-settings-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const options = { env: { OWNER_CHAT_ID: '11', CUSTOMER_AI_ENABLED: '1', CUSTOMER_AI_DAILY_LIMIT: '5' }, customerAIPolicyRoot: root };
  const status = await handlePrivateTelegramUpdate(update('/customer-ai'), options);
  assert.match(status.answer, /aktif.*5 permintaan/);
  const limited = await handlePrivateTelegramUpdate(update('/customer-ai limit 3'), options);
  assert.match(limited.answer, /3 permintaan/);
  const off = await handlePrivateTelegramUpdate(update('/customer-ai off'), options);
  assert.match(off.answer, /nonaktif.*3 permintaan/);
  const blocked = await handlePrivateTelegramUpdate(update('/customer-ai limit 21'), options);
  assert.match(blocked.answer, /tidak berubah/);
  const stored = await fs.readFile(path.join(root, 'data/customer-ai/usage.json'), 'utf8');
  assert.doesNotMatch(stored, /OWNER_CHAT_ID|TELEGRAM|API_KEY/);
});

test('owner code-agent commands are private-owner scoped and expose safe workflow rules', async t => {
  const fs = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-owner-code-'));
  await fs.mkdir(path.join(root, 'telegram'), { recursive: true });
  await fs.writeFile(path.join(root, 'telegram/agent.js'), 'export const ok = true;\n');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const denied = await handlePrivateTelegramUpdate(update('/code-files', { chatId: 12 }), { env: { OWNER_CHAT_ID: '11' }, ownerCodeRoot: root, sendMessage: async () => {} });
  assert.ok(!denied.answer, 'non-owner tidak boleh mendapat isi source code');
  assert.ok(denied.ignored || denied.reason === 'hint-throttled' || denied.reason === 'private-boundary-hint', `alasan penolkan harus jelas: ${denied.reason}`);
  const listed = await handlePrivateTelegramUpdate(update('/code-files'), { env: { OWNER_CHAT_ID: '11' }, ownerCodeRoot: root });
  assert.match(listed.answer, /telegram\/agent.js/);
  const help = await handlePrivateTelegramUpdate(update('/code-help'), { env: { OWNER_CHAT_ID: '11' }, ownerCodeRoot: root });
  assert.match(help.answer, /backup otomatis/);
  assert.match(help.answer, /Tidak ada shell bebas/);
});


test('owner can inspect and change stock via a private command, but non-owner cannot', async t => {
  const fs = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-owner-stock-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const env = { OWNER_CHAT_ID: '11', TELEGRAM_STORE_SETTINGS_PATH: path.join(root, 'settings.json'), TELEGRAM_STORE_DATA_PATH: path.join(root, 'store.json'), STORE_STOCK_JSON: '{\"telegram\":{\"free\":2}}' };
  const listing = await handlePrivateTelegramUpdate(update('/store-stock'), { env });
  assert.match(listing.answer, /telegram\/free.*2 tersedia dari 2/);
  const changed = await handlePrivateTelegramUpdate(update('/store-stock set telegram free 4'), { env });
  assert.match(changed.answer, /diubah dari 2 menjadi 4/);
  assert.match(changed.answer, /tidak dibatalkan/);
  const denied = await handlePrivateTelegramUpdate(update('/store-stock set telegram free 0', { chatId: 12 }), { env });
  assert.equal(denied.ignored, true);
  assert.equal(JSON.parse(await fs.readFile(env.TELEGRAM_STORE_SETTINGS_PATH, 'utf8')).stock.telegram.free, 4);
});

test('WhatsApp pairing replies never claim to monitor or deliver codes and never pass the request to AI', async () => {
  let core = 0;
  const env = { OWNER_CHAT_ID: '11' };
  const direct = await handlePrivateTelegramUpdate(update('/wa-pairing'), { env });
  assert.match(direct.answer, /tidak dibuat atau dipantau lewat chat/i);
  assert.match(direct.answer, /dashboard web HTTPS/i);
  assert.doesNotMatch(direct.answer, /\b\d{6,}\b/);
  const freeText = await handlePrivateTelegramUpdate(update('Tolong pantau pairing WhatsApp lalu kirim code-nya'), { env, coreHandler: () => { core++; } });
  assert.match(freeText.answer, /tidak bisa memantau sesi WA/i);
  const phoneRequest = await handlePrivateTelegramUpdate(update('Aku mau tes bot WA +62 831 2345 6789'), { env, coreHandler: () => { core++; } });
  assert.match(phoneRequest.answer, /jangan kirim nomor/i);
  assert.doesNotMatch(phoneRequest.answer, /831|2345|6789/);
  assert.equal(core, 0);
});
