import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import handler from './store-webhook.js';

function response(){return{code:200,payload:null,status(code){this.code=code;return this;},json(payload){this.payload=payload;return this;}};}
function withEnv(values){const before={};for(const [key,value]of Object.entries(values)){before[key]=process.env[key];if(value==null)delete process.env[key];else process.env[key]=value;}return()=>{for(const[key,value]of Object.entries(before)){if(value==null)delete process.env[key];else process.env[key]=value;}};}

test('customer webhook rejects missing or invalid secret without processing updates',async()=>{
 const restore=withEnv({TELEGRAM_STORE_WEBHOOK_SECRET:'store-secret-test',TELEGRAM_STORE_BOT_TOKEN:'store-token-test'});
 try {const req={method:'POST',headers:{'x-telegram-bot-api-secret-token':'wrong'},body:{update_id:1}};const res=response();await handler(req,res);assert.equal(res.code,401);assert.deepEqual(res.payload,{ok:false});}finally{restore();}
});

test('customer webhook rejects absent store token',async()=>{
 const restore=withEnv({TELEGRAM_STORE_WEBHOOK_SECRET:'store-secret-test',TELEGRAM_STORE_BOT_TOKEN:null});
 try {const req={method:'POST',headers:{'x-telegram-bot-api-secret-token':'store-secret-test'},body:{}};const res=response();await handler(req,res);assert.equal(res.code,503);}finally{restore();}
});

test('customer webhook handles valid private /start without using owner token',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nila-store-webhook-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const restore=withEnv({TELEGRAM_STORE_WEBHOOK_SECRET:'store-secret-test',TELEGRAM_STORE_BOT_TOKEN:'customer-only-token',TELEGRAM_OWNER_BOT_TOKEN:null,OWNER_CHAT_ID:null,TELEGRAM_STORE_DATA_PATH:path.join(dir,'store.json')});
 const priorFetch=globalThis.fetch;const requests=[];globalThis.fetch=async(url,init)=>{requests.push(String(url));return{ok:true,status:200,json:async()=>({ok:true,result:{message_id:1}})};};
 try {const req={method:'POST',headers:{'x-telegram-bot-api-secret-token':'store-secret-test'},body:{update_id:2,message:{chat:{id:55,type:'private'},from:{id:55,first_name:'Test'},text:'/start'}}};const res=response();await handler(req,res);assert.equal(res.code,200);assert.ok(requests.some(url=>url.includes('customer-only-token/sendPhoto')));assert.ok(requests.every(url=>!url.includes('undefined')));}finally{globalThis.fetch=priorFetch;restore();}
});
