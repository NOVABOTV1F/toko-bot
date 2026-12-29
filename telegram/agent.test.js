import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { handleTelegramUpdate, safePublicHttps } from './agent.js';
import { clearTelegramMemory, getTelegramMemory, getTelegramResearch, saveTelegramResearch, setTelegramMemory } from './state.js';

const priorStatePath=process.env.TELEGRAM_STATE_PATH;const testStateDir=await fs.mkdtemp(path.join(os.tmpdir(),'lina-telegram-state-'));process.env.TELEGRAM_STATE_PATH=path.join(testStateDir,'state.json');
test.after(async()=>{if(priorStatePath===undefined)delete process.env.TELEGRAM_STATE_PATH;else process.env.TELEGRAM_STATE_PATH=priorStatePath;await fs.rm(testStateDir,{recursive:true,force:true});});

const makeUpdate = (text, { chatId=11, type='private', userId=chatId }={}) => ({message:{text,chat:{id:chatId,type},from:{id:userId},message_id:4}});

test('Telegram agent ignores anyone except the private owner chat', async () => {
  const sent=[];
  const result=await handleTelegramUpdate(makeUpdate('hello',{chatId:2}),{env:{OWNER_CHAT_ID:'1'},sendMessage:(...args)=>sent.push(args)});
  assert.equal(result.ignored,true);
  assert.equal(sent.length,0);
});

test('Telegram agent supports owner chat, WIB time, raw GitHub read, and tools', async () => {
  const sent=[];
  const env={OWNER_CHAT_ID:'11'};
  const sendMessage=(...args)=>sent.push(args);
  const fetchImpl=async url=>String(url).includes('raw.githubusercontent.com')?new Response('hello github'):new Response('<title>Example</title><p>hello web</p>');
  const clock=()=>new Date('2026-12-29T05:00:00Z');
  const time=await handleTelegramUpdate(makeUpdate('/waktu'),{env,sendMessage,now:clock});
  assert.match(time.answer,/WIB|GMT\+7|12\.00/);
  const file=await handleTelegramUpdate(makeUpdate('baca github https://raw.githubusercontent.com/a/b/main/README.md'),{env,fetchImpl,sendMessage,now:clock});
  assert.match(file.answer,/hello github/);
  const site=await handleTelegramUpdate(makeUpdate('cek website https://example.com'),{env,fetchImpl,sendMessage,now:clock});
  assert.match(site.answer,/Example/);
  const math=await handleTelegramUpdate(makeUpdate('/math (12+3)*4'),{env,sendMessage,now:clock});
  assert.match(math.answer,/60/);
  assert.equal(sent.length,4);
});

test('DKEY commands never fall through to general AI', async () => {
  const sent=[];
  const env={OWNER_CHAT_ID:'11',AI_GEMINI_KEY_1:'dummy-general-key'};
  const result=await handleTelegramUpdate(makeUpdate('/aim hello'),{env,sendMessage:(...args)=>sent.push(args)});
  assert.match(result.answer,/DKEY|chatbot belum dikonfigurasi/i);
  assert.doesNotMatch(result.answer,/Gemini|OpenRouter|Groq/i);
});

test('Telegram owner can use AI provider slots without revealing keys', async () => {
  const sent=[];
  const env={OWNER_CHAT_ID:'11',AI_GEMINI_KEY_1:'private-secret-key-value'};
  const result=await handleTelegramUpdate(makeUpdate('/keys'),{env,sendMessage:(...args)=>sent.push(args)});
  assert.match(result.answer,/Gemini/);
  assert.match(result.answer,/terpasang/);
  assert.doesNotMatch(result.answer,/private-secret-key-value/);
});

test('Telegram group operations are restricted to owner sender', async () => {
  const sent=[];
  const env={OWNER_CHAT_ID:'11'};
  const regular=await handleTelegramUpdate(makeUpdate('/open',{chatId:-1001,type:'supergroup',userId:12}),{env,sendMessage:(...args)=>sent.push(args)});
  assert.equal(regular.ignored,true);
  assert.equal(sent.length,0);
});

test('website tool rejects localhost, IPs, and non-HTTPS URLs', () => {
  for(const url of ['http://example.com','https://localhost/','https://127.0.0.1/','https://user:pass@example.com']) assert.throws(()=>safePublicHttps(url));
  assert.equal(safePublicHttps('https://example.com').hostname,'example.com');
});

test('Telegram menu and games are available through slash commands', async () => {
  const sent=[];const env={OWNER_CHAT_ID:'11'};
  const menu=await handleTelegramUpdate(makeUpdate('/menu'),{env,sendMessage:(...args)=>sent.push(args)});
  assert.match(menu.answer,/\/play/);assert.match(menu.answer,/\/wordle/);
  const game=await handleTelegramUpdate(makeUpdate('/tebakkata'),{env,sendMessage:(...args)=>sent.push(args)});
  assert.match(game.answer,/huruf|benda/i);
});

test('Telegram search adapter returns sources and records actual research timing', async () => {
  const old=globalThis.fetch,rows=Array.from({length:3},(_,i)=>({videoRenderer:{videoId:`id${i}`,title:{runs:[{text:`Song ${i}`}]},ownerText:{runs:[{text:`Artist ${i}`}]}}}));
  globalThis.fetch=async()=>new Response(`<script>var ytInitialData = ${JSON.stringify({items:rows})};</script>`,{status:200});
  try { const sent=[];const result=await handleTelegramUpdate(makeUpdate('/ytscan song'),{env:{OWNER_CHAT_ID:'11',RESEARCH_CHANNEL_ID:'-100123'},sendMessage:(...args)=>sent.push(args)}); assert.ok(sent.some(([id])=>String(id)==='-100123'));assert.match(result.answer,/RISET/);assert.match(result.answer,/Mulai:/);assert.match(result.answer,/Selesai:/);assert.match(result.answer,/Total nyata:/);assert.match(result.answer,/Song 0/);assert.match(result.answer,/Artist 2/);const saved=await getTelegramResearch('11');assert.match(saved.details,/youtube.com/);assert.ok(saved.completedAt); }
  finally {globalThis.fetch=old;}
});

test('owner private memory is text-only, compact, and deletable', async () => {
  const names=['DEFAULT_AI_PROVIDER','AI_GEMINI_KEY_1'],saved=Object.fromEntries(names.map(k=>[k,process.env[k]])),oldFetch=globalThis.fetch;
  process.env.DEFAULT_AI_PROVIDER='gemini';process.env.AI_GEMINI_KEY_1='test-only-placeholder';
  globalThis.fetch=async()=>new Response(JSON.stringify({candidates:[{content:{parts:[{text:'Jawaban ringkas AI'}]}}]}),{status:200,headers:{'content-type':'application/json'}});
  try { const result=await handleTelegramUpdate(makeUpdate('Ingat rencana toko Lina'),{env:{OWNER_CHAT_ID:'11'},sendMessage:()=>{}});assert.match(result.answer,/Jawaban ringkas AI/);const memory=await getTelegramMemory('11');assert.match(memory.summary,/rencana toko Lina/);assert.match(memory.summary,/Jawaban ringkas AI/);assert.ok(memory.rows.length<=6);assert.equal(memory.rows.some(row=>Object.hasOwn(row,'media')),false);const forgotten=await handleTelegramUpdate(makeUpdate('/lupamemori'),{env:{OWNER_CHAT_ID:'11'},sendMessage:()=>{}});assert.match(forgotten.answer,/dihapus/);assert.equal(await getTelegramResearch('11'),null);assert.equal((await getTelegramMemory('11')).rows.length,0); }
  finally {globalThis.fetch=oldFetch;for(const k of names){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];}}
});

test('Telegram group moderation and text research state persist with private file permissions', async () => {
  const calls=[];const fetchImpl=async(url)=>{calls.push(String(url));let result={};if(String(url).includes('/getMe'))result={id:999};else if(String(url).includes('/getChatMember'))result={status:'administrator'};else if(String(url).includes('/getChat'))result={id:-1001,type:'supergroup',title:'Test'};return new Response(JSON.stringify({ok:true,result}),{status:200,headers:{'content-type':'application/json'}});};
  const update={message:{text:'/nolink on',chat:{id:-1001,type:'supergroup'},from:{id:11},message_id:8}};const result=await handleTelegramUpdate(update,{env:{OWNER_CHAT_ID:'11',TELEGRAM_BOT_TOKEN:'test'},fetchImpl,sendMessage:()=>{}});assert.match(result.answer,/nolink diaktifkan/);assert.ok(calls.some(x=>x.includes('/getChatMember')));
  await setTelegramMemory('11',[{role:'user',content:'teks saja'}]);await saveTelegramResearch('11',{query:'kuota',startedAt:new Date().toISOString(),completedAt:new Date().toISOString(),elapsedMs:12,details:'Sumber https://example.com'});
  const saved=await fs.readFile(process.env.TELEGRAM_STATE_PATH,'utf8');assert.match(saved,/"nolink":true/);assert.match(saved,/teks saja/);assert.ok(saved.includes('Sumber https://example.com'));const st=await fs.stat(process.env.TELEGRAM_STATE_PATH);assert.equal(st.mode&0o077,0);
});
