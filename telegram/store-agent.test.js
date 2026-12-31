import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { handleStoreTelegramUpdate } from './store-agent.js';
import { getStoreBalance, getStoreOrders } from './store-state.js';

async function fixture(extra={}) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nila-store-agent-'));
  const {animeImageFetcher=async()=>{throw new Error('mock anime source offline');},...envExtra}=extra;
  const env={TELEGRAM_STORE_BOT_TOKEN:'store-token-test',TELEGRAM_STORE_DATA_PATH:path.join(dir,'store.json'),STORE_STOCK_JSON:'{"telegram":{"free":2},"whatsapp":{"free":1}}',...envExtra};
  const requests=[];
  const fetchImpl=async(url,init={})=>{requests.push({url:String(url),init});return{ok:true,status:200,json:async()=>({ok:true,result:{message_id:requests.length}})};};
  const cleanup=()=>fs.rm(dir,{recursive:true,force:true});
  const call=async(update)=>handleStoreTelegramUpdate(update,{env,fetchImpl,now:()=>new Date('2026-12-30T10:00:00.000Z'),startedAt:Date.now()-120000,animeImageFetcher});
  const callback=async(data,id=123,updateId=100)=>call({update_id:updateId,callback_query:{id:`cb${updateId}`,from:{id,first_name:'Lina'},message:{chat:{id,type:'private'}},data}});
  const lastText=()=>{const item=requests.filter(r=>r.url.endsWith('/sendMessage')).at(-1);return item?JSON.parse(item.init.body).text:'';};
  return{env,requests,cleanup,call,callback,lastText};
}

test('/start sends dynamically sourced anime art with license credit and keeps the persistent menu',async t=>{
  const f=await fixture({animeImageFetcher:async()=>({buffer:Buffer.from([1,2,3]),mime:'image/jpeg',fileName:'commons-anime.jpg',credit:'Gambar: Artist Test · CC BY 4.0 · Wikimedia Commons: https://commons.wikimedia.org/wiki/File:Anime.jpg'})});t.after(f.cleanup);
  const first=await f.call({update_id:1,message:{chat:{id:11,type:'private'},from:{id:11,first_name:'Nila'},text:'/start'}});assert.equal(first.ignored,false);
  const photo=f.requests.find(r=>r.url.endsWith('/sendPhoto'));assert.ok(photo);assert.match(photo.url,/store-token-test\/sendPhoto$/);
  const form=photo.init.body;const caption=form.get('caption');assert.match(caption,/Selamat datang, Nila/);assert.match(caption,/Artist Test/);assert.match(caption,/CC BY 4.0/);assert.match(caption,/Runtime bot:/);assert.match(caption,/ID pengguna: 11/);assert.match(caption,/Saldo kamu, Nila: Rp0/);assert.match(caption,/Poin loyalitas: 0 🎁/);
  const keyboard=JSON.parse(form.get('reply_markup'));const texts=keyboard.inline_keyboard.flat().map(x=>x.text);for(const item of ['🛒 Beli Bot','👤 Profil & Saldo','💸 Transfer Saldo','⭐ User VIP','🆘 Bantuan / Support','🤖 Bot Saya','➕ Deposit','🎟️ Redeem Code'])assert.ok(texts.includes(item));
  await f.call({update_id:2,message:{chat:{id:11,type:'private'},from:{id:11,first_name:'Nila'},text:'/start'}});
  assert.match(f.requests.filter(r=>r.url.endsWith('/sendPhoto')).at(-1).init.body.get('caption'),/Selamat kembali, Nila 💗/);
  const userBalance=await getStoreBalance('11',{env:f.env});assert.equal(userBalance.loyaltyPoints,0);
});


test('/start falls back to bundled anime art when Commons is unavailable',async t=>{
  const f=await fixture({animeImageFetcher:async()=>{throw new Error('offline');}});t.after(f.cleanup);
  await f.call({update_id:3,message:{chat:{id:11,type:'private'},from:{id:11,first_name:'Nila'},text:'/start'}});
  const photo=f.requests.find(r=>r.url.endsWith('/sendPhoto'));assert.ok(photo);
  assert.match(photo.init.body.get('photo').name,/^store-anime-0[1-3]\.jpg$/);
  assert.match(photo.init.body.get('caption'),/Selamat datang, Nila/);
});

test('menu callback keeps the purchase flow in-chat; Free order is zero cost and needs owner review',async t=>{
  const f=await fixture();t.after(f.cleanup);await f.call({update_id:10,message:{chat:{id:123,type:'private'},from:{id:123,first_name:'Lina'},text:'/start'}});
  await f.callback('menu:buy');assert.match(f.lastText(),/Pilih jenis bot sesuai pilihanmu/);
  await f.callback('buy:plan:telegram');assert.match(f.lastText(),/Pilih paket untuk Bot Telegram/);
  await f.callback('buy:tier:telegram:free');assert.match(f.lastText(),/Pilih durasi/);assert.match(f.lastText(),/Stok tersedia: 2/);
  await f.callback('buy:duration:telegram:free:50');assert.match(f.lastText(),/Total: Rp0/);assert.match(f.lastText(),/Paket Free tanpa biaya/);
  await f.callback('buy:free:telegram:free:50',123,110);assert.match(f.lastText(),/Total: Rp0/);assert.match(f.lastText(),/Tidak ada biaya dan jangan transfer/);
  const orders=await getStoreOrders('123',{env:f.env});assert.equal(orders.length,1);assert.equal(orders[0].priceIDR,0);assert.equal(orders[0].status,'menunggu_owner');
});

test('store bot ignores group messages and group callbacks',async t=>{
  const f=await fixture();t.after(f.cleanup);
  assert.deepEqual(await f.call({update_id:20,message:{chat:{id:-55,type:'group'},from:{id:123,first_name:'Lina'},text:'/start'}}),{ignored:true});
  assert.deepEqual(await f.call({update_id:21,callback_query:{id:'group',from:{id:123},message:{chat:{id:-55,type:'group'}},data:'menu:buy'}}),{ignored:true});
  assert.equal(f.requests.length,0);
});

test('support menu keeps contact phone in help-only context',async t=>{
  const f=await fixture({SUPPORT_PHONE:'TEST-SUPPORT-NUMBER',STORE_SUPPORT_NAME:'Support'});t.after(f.cleanup);
  await f.call({update_id:30,message:{chat:{id:123,type:'private'},from:{id:123,first_name:'Lina'},text:'/start'}});
  await f.callback('menu:support');assert.match(f.lastText(),/Support/);assert.match(f.lastText(),/TEST-SUPPORT-NUMBER/);assert.match(f.lastText(),/bukan nomor akses\/owner bot/);
});
