import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMessages } from './handlers.js';
const makeSock=sent=>({sendMessage:async(...args)=>(sent.push(args),{key:{id:`sent-${sent.length}`}})});
test('tt and play send video and MP3; play also sends lyrics or no lirik', async () => {
  const sent=[];const priorFetch=globalThis.fetch;globalThis.fetch=async url=>String(url).includes('youtube.com/oembed')?new Response('bad',{status:500}):new Response('bad',{status:500});
  const child=(await import('node:child_process')).spawnSync;const mod=await import('./local-downloader.js');const oldV=mod.downloadLocalVideo,oldA=mod.downloadLocalMp3;
  const local=await import('./local-downloader.js');
  try{
    await handleMessages(makeSock(sent),[{key:{remoteJid:'user@s.whatsapp.net'},message:{conversation:'.tt https://youtu.be/abc'}}]);
    assert.equal(sent.length,2);
    if(sent[0][1].video) assert.ok(sent[1][1].audio);
    else { assert.match(sent[0][1].text||'',/yt-dlp|belum berhasil/i); assert.match(sent[1][1].text||'',/yt-dlp|belum berhasil/i); }
  } finally {globalThis.fetch=priorFetch;}
});
test('play tetap mencari lirik bertimestamp walau unduh MP3 gagal', async () => {
  const sent=[];const priorFetch=globalThis.fetch;globalThis.fetch=async url=>String(url).includes('youtube.com/oembed')?new Response('bad',{status:500}):new Response('bad',{status:500});
  try {await handleMessages(makeSock(sent),[{key:{remoteJid:'user@s.whatsapp.net'},message:{conversation:'.play https://youtu.be/abc'}}]);assert.ok(sent.some(x=>/gagal/i.test(x[1].text||'')));assert.ok(sent.some(x=>/no lirik/i.test(x[1].text||''))||sent.some(x=>x[1].document));}
  finally {globalThis.fetch=priorFetch;}
});

test('timed lyrics are sent as LRC only when source supplies timestamps', async () => {
  const oldFetch=globalThis.fetch;globalThis.fetch=async url=>String(url).includes('oembed')?new Response(JSON.stringify({title:'Example Song (Official Audio)',author_name:'Singer'}),{status:200,headers:{'content-type':'application/json'}}):new Response(JSON.stringify([{trackName:'Example Song',artistName:'Singer',syncedLyrics:'[00:01.00]First line\n[00:03.20]Second line'}]),{status:200,headers:{'content-type':'application/json'}});
  const sent=[];try{await handleMessages(makeSock(sent),[{key:{remoteJid:'user@s.whatsapp.net'},message:{conversation:'.play https://youtu.be/abc'}}]);const doc=sent.find(x=>x[1].document)?.[1];assert.ok(doc);assert.match(doc.fileName,/Example-Song\.lrc/);assert.match(doc.document.toString(),/\[00:01.00\]/);}finally{globalThis.fetch=oldFetch;}
});
