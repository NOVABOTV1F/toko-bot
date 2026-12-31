import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { handleMessages } from './handlers.js';
import { registerWhatsAppMediaUser } from './whatsapp-registration.js';

const makeSock=sent=>({sendMessage:async(...args)=>(sent.push(args),{key:{id:`sent-${sent.length}`}})});
async function registeredRoot(t, number='6281234567890'){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'nila-music-flow-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await registerWhatsAppMediaUser(number,{root});
  return root;
}
const testMedia={video:async()=>({buffer:Buffer.from('video'),mime:'video/mp4'}),audio:async()=>({buffer:Buffer.from('audio'),mime:'audio/mpeg'})};

test('tt sends video and MP3 for a registered WhatsApp user', async t => {
  const root=await registeredRoot(t),sent=[];
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async()=>new Response('not found',{status:500});
  try{
    await handleMessages(makeSock(sent),[{key:{remoteJid:'6281234567890@s.whatsapp.net'},message:{conversation:'.tt https://youtu.be/example'}}],{registrationRoot:root,mediaServices:testMedia});
    assert.equal(sent.length,2);
    assert.ok(sent[0][1].video);assert.ok(sent[1][1].audio);
  } finally {globalThis.fetch=oldFetch;}
});

test('play sends video and MP3, then explains when timestamped lyrics are unavailable', async t => {
  const root=await registeredRoot(t),sent=[];
  const oldFetch=globalThis.fetch;globalThis.fetch=async()=>new Response('not found',{status:500});
  try{
    await handleMessages(makeSock(sent),[{key:{remoteJid:'6281234567890@s.whatsapp.net'},message:{conversation:'.play https://youtu.be/example'}}],{registrationRoot:root,mediaServices:testMedia});
    assert.ok(sent.some(x=>x[1].video));assert.ok(sent.some(x=>x[1].audio));assert.ok(sent.some(x=>/no lirik/i.test(x[1].text||'')));
  } finally {globalThis.fetch=oldFetch;}
});

test('timed lyrics are sent as LRC only when source supplies timestamps', async t => {
  const root=await registeredRoot(t),oldFetch=globalThis.fetch;
  globalThis.fetch=async url=>String(url).includes('oembed')?new Response(JSON.stringify({title:'Example Song (Official Audio)',author_name:'Singer'}),{status:200,headers:{'content-type':'application/json'}}):new Response(JSON.stringify([{trackName:'Example Song',artistName:'Singer',syncedLyrics:'[00:01.00]First line\n[00:03.20]Second line'}]),{status:200,headers:{'content-type':'application/json'}});
  const sent=[];try{
    await handleMessages(makeSock(sent),[{key:{remoteJid:'6281234567890@s.whatsapp.net'},message:{conversation:'.play https://youtu.be/example'}}],{registrationRoot:root,mediaServices:testMedia});
    const doc=sent.find(x=>x[1].document)?.[1];assert.ok(doc);assert.match(doc.fileName,/Example-Song\.lrc/);assert.match(doc.document.toString(),/\[00:01.00\]/);
  }finally{globalThis.fetch=oldFetch;}
});
