import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePrivateTelegramUpdate } from './private-agent.js';

const update = (text, { chatId = 11, type = 'private', userId = chatId } = {}) => ({ message: { text, chat: { id: chatId, type }, from: { id: userId }, message_id: 7 } });

test('private Telegram agent ignores all non-owner chats and groups without external calls', async () => {
  let sent = 0, core = 0;
  for (const event of [update('/keys', { chatId: 12 }), update('/keys', { chatId: -100, type: 'supergroup', userId: 11 })]) {
    const result = await handlePrivateTelegramUpdate(event, { env: { OWNER_CHAT_ID: '11' }, sendMessage: () => { sent++; }, coreHandler: () => { core++; } });
    assert.equal(result.ignored, true);
  }
  assert.equal(sent, 0); assert.equal(core, 0);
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

test('legacy fourth-provider commands are disabled in the private Telegram agent', async () => {
  let core = 0;
  const result = await handlePrivateTelegramUpdate(update('/aim hi'), { env: { OWNER_CHAT_ID: '11', DKEY_API_KEY: 'must-not-be-used' }, coreHandler: () => { core++; } });
  assert.match(result.answer, /hanya memakai tiga provider/i);
  assert.equal(core, 0);
  assert.doesNotMatch(result.answer, /must-not-be-used/);
});

test('private owner menu does not expose customer or group controls', async () => {
  const result = await handlePrivateTelegramUpdate(update('/menu'), { env: { OWNER_CHAT_ID: '11' } });
  assert.match(result.answer, /agent owner privat/i);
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
