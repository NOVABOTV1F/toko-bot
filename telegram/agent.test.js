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

test('Telegram /play sends status and direct watch media without an undefined send binding', async () => {
  const sent = [], media = [], downloaded = [];
  const mediaServices = {
    getSourceMetadata: async url => ({ title: 'Test track', source: url }),
    downloadNazeVideo: async url => { downloaded.push(['video', url]); return { buffer: Buffer.from('video'), mime: 'video/mp4' }; },
    downloadNazeMp3: async url => { downloaded.push(['audio', url]); return { buffer: Buffer.from('audio'), mime: 'audio/mpeg' }; },
    getTimedLyrics: async () => ({ lrc: null }),
  };
  const urls = ['https://youtube.com/watch?v=WVRqPZaFjzw'];
  for (const url of urls) {
    const result = await handleTelegramUpdate(makeUpdate(`/play ${url}`), {
      env: { OWNER_CHAT_ID: '11' }, mediaServices,
      sendMessage: async (...args) => sent.push(args), sendMedia: async (...args) => media.push(args),
    });
    assert.equal(result.ignored, false);
    assert.match(result.answer, /Selesai, media terkirim/);
  }
  assert.equal(sent.filter(([, text]) => String(text).includes('Status: permintaan diterima')).length, 1);
  assert.deepEqual(downloaded.map(([, url]) => url), urls.flatMap(url => [url, url]));
  assert.equal(media.length, 2);
  assert.equal(media.filter(([, payload]) => payload.method === 'sendVideo').length, 1);
  assert.equal(media.filter(([, payload]) => payload.method === 'sendAudio').length, 1);
});

test('Telegram /play rejects a YouTube Community Post once and does not fabricate media or lyrics', async () => {
  const sent = [], media = []; let invoked = 0;
  const result = await handleTelegramUpdate(makeUpdate('/play https://youtube.com/post/Ugkx_example?surface=shorts'), {
    env: { OWNER_CHAT_ID: '11' },
    mediaServices: { getSourceMetadata: async () => { invoked++; return { title: 'not used' }; }, downloadNazeVideo: async () => { invoked++; }, downloadNazeMp3: async () => { invoked++; }, getTimedLyrics: async () => { invoked++; } },
    sendMessage: async (...args) => sent.push(args), sendMedia: async (...args) => media.push(args),
  });
  assert.match(result.answer, /Community Post bukan tautan video langsung/);
  assert.match(result.answer, /Bagikan → Salin link/);
  assert.equal(invoked, 0);
  assert.equal(media.length, 0);
  assert.equal(sent.length, 1);
});

test('Telegram downloader falls back to local yt-dlp when the online media service fails', async () => {
  const media = [], sent = [], attempted = [];
  const result = await handleTelegramUpdate(makeUpdate('/mp3 https://youtube.com/watch?v=example'), {
    env: { OWNER_CHAT_ID: '11' },
    mediaServices: {
      getSourceMetadata: async () => ({ title: 'Fallback track' }),
      downloadNazeMp3: async () => { attempted.push('online'); throw new Error('HTTP 503'); },
      downloadLocalMp3: async () => { attempted.push('local'); return { buffer: Buffer.from('audio'), mime: 'audio/mpeg' }; },
    },
    sendMessage: async (...args) => sent.push(args),
    sendMedia: async (...args) => media.push(args),
  });
  assert.deepEqual(attempted, ['online', 'local']);
  assert.match(result.answer, /Selesai, media terkirim/);
  assert.equal(media.length, 1);
  assert.equal(media[0][1].method, 'sendAudio');
});

test('Telegram downloader reports both safe failure reasons if online and local downloaders fail', async () => {
  const result = await handleTelegramUpdate(makeUpdate('/mp3 https://youtube.com/watch?v=example'), {
    env: { OWNER_CHAT_ID: '11' },
    mediaServices: {
      getSourceMetadata: async () => ({ title: '' }),
      downloadNazeMp3: async () => { throw new Error('HTTP 503 https://private.example/path?token=not-for-chat'); },
      downloadLocalMp3: async () => { throw new Error('yt-dlp belum terpasang'); },
    },
    sendMessage: async () => {}, sendMedia: async () => {},
  });
  assert.match(result.answer, /Layanan online: HTTP 503 \[tautan disamarkan\]/);
  assert.match(result.answer, /downloader lokal: yt-dlp belum terpasang/);
  assert.doesNotMatch(result.answer, /private\.example|not-for-chat/);
});

test('Telegram: kegagalan TikTok karena impersonation ditampilkan rapi, tidak potong tengah kalimat', async () => {
  const friendly = 'Sumber ini menolak bot (butuh komponen curl_cffi di server, belum dipasang). TikTok/Shorts sering balas 403. Coba tautan YouTube.';
  const result = await handleTelegramUpdate(makeUpdate('/tt https://vt.tiktok.com/YSJxSS8dD9/'), {
    env: { OWNER_CHAT_ID: '11' },
    mediaServices: {
      getSourceMetadata: async () => ({ title: '' }),
      downloadNazeVideo: async () => { throw new Error('Layanan media online (NaZe) belum dikonfigurasi oleh owner: isi NAZE_API_KEY di linadigital.env lalu restart bot.'); },
      downloadLocalVideo: async () => { throw new Error(friendly); },
      downloadLocalMp3: async () => { throw new Error(friendly); },
    },
    sendMessage: async () => {}, sendMedia: async () => {},
  });
  assert.match(result.answer, /curl_cffi/);
  assert.ok(result.answer.includes(friendly.slice(0, 120)), 'pesan tidak boleh terpotong di tengah: ' + result.answer);
  assert.doesNotMatch(result.answer, /ERROR:|WARNING:|Traceback|NAZE_API_KEY=|token=/, 'stderr/rahasia tidak boleh tampil: ' + result.answer);
});

test('Telegram /play remains private-owner-only and does not invoke media services for other chats', async () => {
  let invoked = 0, sent = 0;
  const result = await handleTelegramUpdate(makeUpdate('/play https://youtube.com/watch?v=example', { chatId: 12, userId: 12 }), {
    env: { OWNER_CHAT_ID: '11' },
    mediaServices: { getSourceMetadata: async () => { invoked++; }, downloadNazeVideo: async () => { invoked++; }, downloadNazeMp3: async () => { invoked++; } },
    sendMessage: () => { sent++; }, sendMedia: () => { invoked++; },
  });
  assert.equal(result.ignored, true); assert.equal(invoked, 0); assert.equal(sent, 0);
});

test('Telegram legacy aim command clarifies AI provider slots are not capability limits', async () => {
  const sent=[];let calls=0;
  const env={OWNER_CHAT_ID:'11',AI_GEMINI_KEY_1:'dummy-general-key',DKEY_API_KEY:'must-not-be-used'};
  const result=await handleTelegramUpdate(makeUpdate('/aim hello'),{env,fetchImpl:async()=>{calls++;return new Response('{}');},sendMessage:(...args)=>sent.push(args)});
  assert.match(result.answer,/bukan batas kemampuan agent/i);
  assert.match(result.answer,/capabilities/i);
  assert.equal(calls,0);
  assert.doesNotMatch(result.answer,/must-not-be-used/);
});

test('Telegram owner can use AI provider slots without revealing keys', async () => {
  const sent=[];
  const env={OWNER_CHAT_ID:'11',AI_GEMINI_KEY_1:'private-secret-key-value'};
  const result=await handleTelegramUpdate(makeUpdate('/keys'),{env,sendMessage:(...args)=>sent.push(args)});
  assert.match(result.answer,/Gemini/);
  assert.match(result.answer,/terpasang/);
  assert.match(result.answer,/v1-1/);
  assert.match(result.answer,/AI_GEMINI_KEY_1/);
  assert.doesNotMatch(result.answer,/private-secret-key-value/);
});


test('owner key-slot helper reveals only the environment variable name and never accepts chat secrets', async () => {
  const env={OWNER_CHAT_ID:'11',AI_GEMINI_KEY_2:''};
  const lookup=await handleTelegramUpdate(makeUpdate('/addkey-v1-2'),{env,sendMessage:()=>{}});
  assert.match(lookup.answer,/v1-2/); assert.match(lookup.answer,/AI_GEMINI_KEY_2/); assert.match(lookup.answer,/masih kosong/);
  const refused=await handleTelegramUpdate(makeUpdate('/addkey-v1-2 actual-secret-value-long'),{env,sendMessage:()=>{}});
  assert.match(refused.answer,/tidak boleh dikirim/); assert.doesNotMatch(refused.answer,/actual-secret-value-long/);
});

test('owner agent ignores every group chat, even the owner, to remain private-only', async () => {
  let networkCalls=0; const fetchImpl=async()=>{networkCalls++;return new Response('{}');};
  const result=await handleTelegramUpdate(makeUpdate('/keys',{chatId:-1001,type:'supergroup',userId:11}),{env:{OWNER_CHAT_ID:'11',TELEGRAM_OWNER_BOT_TOKEN:'test'},fetchImpl,sendMessage:()=>{}});
  assert.equal(result.ignored,true); assert.equal(networkCalls,0);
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

test('Telegram /ytmch returns a real locally composed contact sheet, links and private research', async () => {
  const sharp=(await import('sharp')).default,thumb=await sharp({create:{width:32,height:18,channels:3,background:'#456'}}).jpeg().toBuffer();
  const old=globalThis.fetch,rows=Array.from({length:3},(_,i)=>({videoRenderer:{videoId:`id${i}`,title:{runs:[{text:`Song ${i}`}]},ownerText:{runs:[{text:`Artist ${i}`}]}}}));
  globalThis.fetch=async url=>String(url).includes('youtube.com/results')?new Response(`<script>var ytInitialData = ${JSON.stringify({items:rows})};</script>`,{status:200}):String(url).includes('i.ytimg.com')?new Response(thumb,{status:200,headers:{'content-type':'image/jpeg'}}):new Response('not found',{status:404});
  try { const sent=[],media=[];const result=await handleTelegramUpdate(makeUpdate('/ytmch song'),{env:{OWNER_CHAT_ID:'11'},sendMessage:(...args)=>sent.push(args),sendMedia:(...args)=>media.push(args)}); assert.ok(sent.every(([id])=>String(id)==='11'));assert.equal(sent.some(([id])=>String(id)==='-100123'),false);assert.match(result.answer,/YouTube · 3 hasil/);assert.doesNotMatch(result.answer,/RISET/);assert.match(result.answer,/Song 0/);assert.match(result.answer,/Artist 2/);assert.equal(media.length,1);assert.equal(media[0][1].method,'sendPhoto');const meta=await sharp(media[0][1].buffer).metadata();assert.equal(meta.width,640);assert.equal(meta.height,90);const saved=await getTelegramResearch('11');assert.match(saved.details,/youtube.com/);assert.ok(saved.completedAt); }
  finally {globalThis.fetch=old;}
});

test('removed /ytscan alias is rejected explicitly and capability help is available', async () => {
  const result=await handleTelegramUpdate(makeUpdate('/ytscan song'),{env:{OWNER_CHAT_ID:'11'}});
  assert.match(result.answer,/Perintah tidak dikenal: \/ytscan/);
  const caps=await handleTelegramUpdate(makeUpdate('/capabilities'),{env:{OWNER_CHAT_ID:'11'}});
  assert.match(caps.answer,/Backend AI: v1 Gemini/);
  assert.match(caps.answer,/shell bebas/i);
});

test('owner private memory is text-only, compact, and deletable', async () => {
  const names=['DEFAULT_AI_PROVIDER','AI_GEMINI_KEY_1'],saved=Object.fromEntries(names.map(k=>[k,process.env[k]])),oldFetch=globalThis.fetch;
  process.env.DEFAULT_AI_PROVIDER='gemini';process.env.AI_GEMINI_KEY_1='test-only-placeholder';
  globalThis.fetch=async()=>new Response(JSON.stringify({candidates:[{content:{parts:[{text:'Jawaban ringkas AI'}]}}]}),{status:200,headers:{'content-type':'application/json'}});
  try { const result=await handleTelegramUpdate(makeUpdate('Ingat rencana toko Lina'),{env:{OWNER_CHAT_ID:'11'},sendMessage:()=>{}});assert.match(result.answer,/Jawaban ringkas AI/);const memory=await getTelegramMemory('11');assert.match(memory.summary,/rencana toko Lina/);assert.match(memory.summary,/Jawaban ringkas AI/);assert.ok(memory.rows.length<=6);assert.equal(memory.rows.some(row=>Object.hasOwn(row,'media')),false);const forgotten=await handleTelegramUpdate(makeUpdate('/lupamemori'),{env:{OWNER_CHAT_ID:'11'},sendMessage:()=>{}});assert.match(forgotten.answer,/dihapus/);assert.equal(await getTelegramResearch('11'),null);assert.equal((await getTelegramMemory('11')).rows.length,0); }
  finally {globalThis.fetch=oldFetch;for(const k of names){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];}}
});

test('Telegram owner-agent stays private-only and private state uses restrictive permissions', async () => {
  const calls=[];const fetchImpl=async(url)=>{calls.push(String(url));return new Response('{}');};
  const update={message:{text:'/nolink on',chat:{id:-1001,type:'supergroup'},from:{id:11},message_id:8}};const result=await handleTelegramUpdate(update,{env:{OWNER_CHAT_ID:'11',TELEGRAM_OWNER_BOT_TOKEN:'test'},fetchImpl,sendMessage:()=>{}});assert.equal(result.ignored,true);assert.equal(calls.length,0);
  await setTelegramMemory('11',[{role:'user',content:'teks saja'}]);await saveTelegramResearch('11',{query:'kuota',startedAt:new Date().toISOString(),completedAt:new Date().toISOString(),elapsedMs:12,details:'Sumber https://example.com'});
  const saved=await fs.readFile(process.env.TELEGRAM_STATE_PATH,'utf8');assert.doesNotMatch(saved,/"nolink":true/);assert.match(saved,/teks saja/);assert.ok(saved.includes('Sumber https://example.com'));const st=await fs.stat(process.env.TELEGRAM_STATE_PATH);assert.equal(st.mode&0o077,0);
});

// --- riwayat unduhan + hapus permanen (fitur baru batch MP3/MP4) ---
async function historyEnv(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-ownhist-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'downloads');
  await fs.mkdir(root, { recursive: true });
  return { env: { OWNER_CHAT_ID: '11', TELEGRAM_STORE_DATA_PATH: path.join(dir, 'telegram-store.json'), DOWNLOAD_ROOT_DIR: root }, root };
}
async function seed(env, root, rows) {
  const { recordDownloadHistory } = await import('./store-state.js');
  for (const row of rows) {
    const file = path.join(root, row.name);
    await fs.writeFile(file, Buffer.alloc(row.size || 4096));
    await recordDownloadHistory('11', [{ kind: row.kind, status: 'stored', sizeBytes: row.size || 4096, path: file, title: row.title }], { env });
  }
}
test('/riwayat kosong dijelaskan, bukan bikin error', async t => {
  const { env } = await historyEnv(t);
  const sent = [];
  const out = await handleTelegramUpdate(makeUpdate('/riwayat'), { env, sendMessage: (...a) => sent.push(a) });
  assert.match(out.answer, /RIWAYAT UNDUHAN · kosong/);
  assert.match(out.answer, /\.hapus <nomor>/);
});
test('/riwayat lalu /hapus 1 menghapus file fisik permanen dan memberi ruang bebas', async t => {
  const { env, root } = await historyEnv(t);
  await seed(env, root, [{ name: 'mp3-besar.mp3', kind: 'mp3', size: 8192, title: 'Lagu Hapus' }, { name: 'mp4-arsip.mp4', kind: 'mp4', size: 4096, title: 'Video Arsip' }]);
  const list = await handleTelegramUpdate(makeUpdate('/riwayat'), { env, sendMessage: () => {} });
  assert.match(list.answer, /1\. MP3 · 0\.0 MB · 📦 masih di server/);
  assert.match(list.answer, /Lagu Hapus/);
  assert.match(list.answer, /File di server: 2/);
  const del = await handleTelegramUpdate(makeUpdate('/hapus 1'), { env, sendMessage: () => {} });
  assert.match(del.answer, /TERHAPUS · 1 entri/);
  assert.match(del.answer, /ruang bebas: 0\.0 MB|8192|0\.0 MB/);
  assert.equal(await fs.stat(path.join(root, 'mp3-besar.mp3')).then(() => true, () => false), false, 'file hilang dari disk');
  assert.equal(await fs.stat(path.join(root, 'mp4-arsip.mp4')).then(() => true, () => false), true, 'entri lain tidak ikut terhapus');
  const again = await handleTelegramUpdate(makeUpdate('/riwayat'), { env, sendMessage: () => {} });
  assert.match(again.answer, /1\. MP4/);
  assert.equal(again.answer.includes('Lagu Hapus'), false);
});
test('/hapus nomor tak dikenal tidak menghapus apa pun, /hapus tanpa angka minta format', async t => {
  const { env, root } = await historyEnv(t);
  await seed(env, root, [{ name: 'jangan.mp3', kind: 'mp3', size: 1024, title: 'Aman' }]);
  const noArg = await handleTelegramUpdate(makeUpdate('/hapus'), { env, sendMessage: () => {} });
  assert.match(noArg.answer, /Format: \.hapus <nomor>/);
  const nope = await handleTelegramUpdate(makeUpdate('/hapus 7'), { env, sendMessage: () => {} });
  assert.match(nope.answer, /Tidak ada yang dihapus/);
  assert.equal(await fs.stat(path.join(root, 'jangan.mp3')).then(() => true, () => false), true);
});
test('/hapussemua minta konfirmasi dulu, baru benar-benar menghapus', async t => {
  const { env, root } = await historyEnv(t);
  await seed(env, root, [{ name: 'a.mp3', kind: 'mp3', size: 1024, title: 'A' }, { name: 'b.mp4', kind: 'mp4', size: 2048, title: 'B' }]);
  const ask = await handleTelegramUpdate(makeUpdate('/hapussemua'), { env, sendMessage: () => {} });
  assert.match(ask.answer, /KONFIRMASI/);
  assert.match(ask.answer, /PERMANEN/);
  assert.equal(await fs.stat(path.join(root, 'a.mp3')).then(() => true, () => false), true, 'belum ada yang hilang sebelum konfirmasi');
  const go = await handleTelegramUpdate(makeUpdate('/hapussemua ya'), { env, sendMessage: () => {} });
  assert.match(go.answer, /RIWAYAT DIBERSIHKAN · 2 entri/);
  assert.deepEqual((await fs.readdir(root)).sort(), [], 'semua file riwayat user hilang');
  const after = await handleTelegramUpdate(makeUpdate('/riwayat'), { env, sendMessage: () => {} });
  assert.match(after.answer, /kosong/);
});
test('/beresi menghapus file sisa tanpa riwayat, data sesi tetap utuh', async t => {
  const { env, root } = await historyEnv(t);
  const { recordDownloadHistory } = await import('./store-state.js');
  const tracked = path.join(root, 'tercatat.mp4');
  await fs.writeFile(tracked, Buffer.alloc(1024));
  await recordDownloadHistory('11', [{ kind: 'mp4', status: 'stored', sizeBytes: 1024, path: tracked }], { env });
  const yatim = path.join(root, 'sisa-crash.mp3');
  await fs.writeFile(yatim, Buffer.alloc(2048));
  const old = new Date(Date.now() - 48 * 3600 * 1000);
  await fs.utimes(yatim, old, old);
  const out = await handleTelegramUpdate(makeUpdate('/beresi'), { env, sendMessage: () => {} });
  assert.match(out.answer, /BERES-BERES FILE SISA/);
  assert.match(out.answer, /File tanpa riwayat \(.24 jam\) dihapus: 1/);
  assert.equal(await fs.stat(yatim).then(() => true, () => false), false);
  assert.equal(await fs.stat(tracked).then(() => true, () => false), true, 'file yang masih ada di riwayat tidak disentuh');
});
test('riwayat unduhan tidak muncul untuk non-owner dan perintah lain tetap aman', async t => {
  const { env, root } = await historyEnv(t);
  await seed(env, root, [{ name: 'rahasia.mp3', kind: 'mp3', size: 1024, title: 'Rahasia' }]);
  const sent = [];
  const intruder = await handleTelegramUpdate(makeUpdate('/hapussemua ya', { chatId: 555 }), { env, sendMessage: (...a) => sent.push(a) });
  assert.equal(intruder.ignored, true);
  assert.equal(sent.length, 0);
  assert.equal(await fs.stat(path.join(root, 'rahasia.mp3')).then(() => true, () => false), true, 'file owner tidak bisa dihapus orang lain');
});

/* ── Batch 2 · /addcode, /give, foto anime (bot owner saja) ───────────────────────── */
const { touchStoreUser, getMembership } = await import('./store-state.js');
const { resetOwnerFlows, handleTelegramUpdate: ownerUpdate } = await import('./agent.js');
const { resetAnimeCooldowns, resetAnimeCategoryCache } = await import('./anime-owner.js');

const ANIME_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
function animeFetch({ failImage = false } = {}) {
  return async url => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/endpoints')) return new Response(JSON.stringify({ waifu: { format: 'gif' }, neko: { format: 'gif' } }), { headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/api/v2/waifu') return new Response(JSON.stringify({ results: [{ artist_name: 'maru', artist_href: 'https://twitter.com/maru', source_url: 'https://twitter.com/maru/status/1', url: 'https://nekos.best/api/v2/waifu/abc.png' }] }), { headers: { 'content-type': 'application/json' } });
    if (failImage) return new Response('nope', { status: 404 });
    return new Response(ANIME_PNG, { headers: { 'content-type': 'image/png' } });
  };
}

async function adminFixture(chatId = 3001, extra = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-owner-admin-'));
  const env = { OWNER_CHAT_ID: String(chatId), TELEGRAM_STORE_DATA_PATH: path.join(dir, 'telegram-store.json'), ...extra };
  const sent = [], media = [];
  const opts = {
    env,
    sendMessage: (id, text) => { sent.push([id, text]); return Promise.resolve({ message_id: 1 }); },
    sendMedia: (id, payload) => { media.push([id, payload]); return Promise.resolve({ message_id: 2 }); },
    fetchImpl: animeFetch(),
  };
  return { dir, env, sent, media, opts, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

test('batch 2: /addcode owner-only, nominal ditolak, tersimpan ke database dan muncul di list', async () => {
  resetOwnerFlows();
  const f = await adminFixture();
  const bad = await ownerUpdate(makeUpdate('/addcode saldo KODE1 5.000', { chatId: f.env.OWNER_CHAT_ID }), f.opts);
  assert.match(bad.answer, /jangan pakai pemisah ribuan/i);
  const big = await ownerUpdate(makeUpdate('/addcode saldo KODE1 1200000', { chatId: f.env.OWNER_CHAT_ID }), f.opts);
  assert.match(big.answer, /maksimal/i);
  const junk = await ownerUpdate(makeUpdate('/addcode saldo K1 10000', { chatId: f.env.OWNER_CHAT_ID }), f.opts);
  assert.match(junk.answer, /4-40 karakter/);
  const ok = await ownerUpdate(makeUpdate('/addcode saldo KODE1 10000 5', { chatId: f.env.OWNER_CHAT_ID }), f.opts);
  assert.match(ok.answer, /KODE1 tersimpan/);
  assert.match(ok.answer, /tanpa restart/);
  const list = await ownerUpdate(makeUpdate('/addcode list', { chatId: f.env.OWNER_CHAT_ID }), f.opts);
  assert.match(list.answer, /KODE1 · saldo · Rp10\.000 · dipakai 0\/5/);
  const db = JSON.parse(await fs.readFile(f.env.TELEGRAM_STORE_DATA_PATH, 'utf8'));
  assert.equal(db.redeemCodes[0].amountIDR, 10000);
  assert.ok(db.auditLog.some(row => row.action === 'add_redeem_code' && row.actor === f.env.OWNER_CHAT_ID));
  // chat lain tetap ditolak total, kode tidak dibuat.
  const stranger = await ownerUpdate(makeUpdate('/addcode saldo IVAN9 10000', { chatId: 4444 }), { ...f.opts, env: f.env });
  assert.equal(stranger.ignored, true);
  assert.equal((await ownerUpdate(makeUpdate('/addcode list', { chatId: f.env.OWNER_CHAT_ID }), f.opts)).answer.match(/IVAN9/g), null);
  await f.cleanup();
});

test('batch 2: /addcode tanya-jawab (interaktif) sampai kode tersimpan, batal di tengah jalan', async () => {
  resetOwnerFlows();
  const f = await adminFixture(3002);
  const chatId = Number(f.env.OWNER_CHAT_ID);
  const start = await ownerUpdate(makeUpdate('/addcode', { chatId }), f.opts);
  assert.match(start.answer, /Langkah 1\/4/);
  const step2 = await ownerUpdate(makeUpdate('saldo', { chatId }), f.opts);
  assert.match(step2.answer, /Nominal saldo \(Rp1\.000/);
  const salah = await ownerUpdate(makeUpdate('10.000', { chatId }), f.opts);
  assert.match(salah.answer, /Nominal ditolak/);
  await ownerUpdate(makeUpdate('20000', { chatId }), f.opts);
  await ownerUpdate(makeUpdate('HANDPHONE', { chatId }), f.opts);
  await ownerUpdate(makeUpdate('ya', { chatId }), f.opts);
  const confirm = await ownerUpdate(makeUpdate('ya', { chatId }), f.opts);
  assert.match(confirm.answer, /HANDPHONE tersimpan/);
  assert.match(confirm.answer, /Rp20\.000/);
  // batal di tengah alur
  await ownerUpdate(makeUpdate('/addcode', { chatId }), f.opts);
  const stop = await ownerUpdate(makeUpdate('batal', { chatId }), f.opts);
  assert.match(stop.answer, /dibatalkan/);
  const idle = await ownerUpdate(makeUpdate('saldo', { chatId }), { ...f.opts, fetchImpl: async () => { throw new Error('ai offline'); } });
  assert.ok(idle.ignored === false, 'teks biasa kembali ke alur normal setelah dibatalkan');
  await f.cleanup();
});

test('batch 2: /give owner-only, konfirmasi "ya", target tak dikenal ditolak, tier ditumpuk', async () => {
  resetOwnerFlows();
  const f = await adminFixture(3003);
  // Jam disuntik supaya tanggal kedaluwarsa bisa dipastikan (bukan hardcode tanggal "hari ini").
  // Tanpa ini tes jadi flaky: grant 30 hari + tumpuk 10 hari bergeser tiap kali tanggal server berubah.
  f.opts.now = () => new Date('2027-01-01T09:00:00.000Z');
  const chatId = Number(f.env.OWNER_CHAT_ID);
  const help = await ownerUpdate(makeUpdate('/give', { chatId }), f.opts);
  assert.match(help.answer, /GIVE · owner memberikan manual/);
  await touchStoreUser({ id: '70031', first_name: 'Rina' }, { env: f.env, now: '2027-01-01T09:00:00.000Z', updateId: 's-1', isStart: true });

  const askSaldo = await ownerUpdate(makeUpdate('/give saldo 70031 25000', { chatId }), f.opts);
  assert.match(askSaldo.answer, /KONFIRMASI GIVE/);
  assert.match(askSaldo.answer, /Rp25\.000/);
  const done = await ownerUpdate(makeUpdate('ya', { chatId }), f.opts);
  assert.match(done.answer, /Saldo user 70031 \+Rp25\.000/);
  const ledger = JSON.parse(await fs.readFile(f.env.TELEGRAM_STORE_DATA_PATH, 'utf8'));
  assert.ok(ledger.auditLog.some(row => row.action === 'add_saldo'));

  const tidakJadi = await ownerUpdate(makeUpdate('/give saldo 70031 10000', { chatId }), f.opts);
  assert.match(tidakJadi.answer, /Balas "ya"/);
  const batal = await ownerUpdate(makeUpdate('tidak', { chatId }), f.opts);
  assert.match(batal.answer, /Give dibatalkan/);

  const asing = await ownerUpdate(makeUpdate('/give saldo 999999 10000', { chatId }), f.opts);
  await ownerUpdate(makeUpdate('ya', { chatId }), f.opts);
  const asingJawab = f.sent.at(-1);
  assert.match(String(asingJawab?.[1] || ''), /belum pernah menghubungi bot/);

  const salahJenis = await ownerUpdate(makeUpdate('/give emas 70031 1', { chatId }), f.opts);
  assert.match(salahJenis.answer, /Jenis give tidak dikenal|Give dibatalkan/);
  const tierNonaktif = await ownerUpdate(makeUpdate('/give tier 70031 kings', { chatId }), f.opts);
  assert.match(tierNonaktif.answer, /belum diaktifkan/);

  const tier1 = await ownerUpdate(makeUpdate('/give tier 70031 pro', { chatId }), f.opts);
  assert.match(tier1.answer, /paket Pro 30 hari/);
  const tierOk = await ownerUpdate(makeUpdate('ya', { chatId }), f.opts);
  assert.match(tierOk.answer, /Paket Pro untuk user 70031/);
  const tier2 = await ownerUpdate(makeUpdate('/give tier 70031 sakti 10', { chatId }), f.opts);
  await ownerUpdate(makeUpdate('ya', { chatId }), f.opts);
  assert.match(String(f.sent.at(-1)?.[1] || ''), /ditumpuk dari/);
  const membership = await getMembership('70031', { env: f.env, now: '2027-01-05T00:00:00.000Z' });
  assert.equal(membership.tier, 'sakti');
  assert.equal(membership.expiresAt.slice(0, 10), '2027-02-10', '10 hari ditumpuk dari akhir paket pro');
  const info = await ownerUpdate(makeUpdate('/give info 70031', { chatId }), f.opts);
  assert.match(info.answer, /Saldo: Rp25\.000/);
  assert.match(info.answer, /Paket: Sakti/);
  await f.cleanup();
});

test('batch 2: /give kode membuat voucher 1x pakai yang hanya bisa dipakai user target', async () => {
  resetOwnerFlows();
  const f = await adminFixture(3004);
  const chatId = Number(f.env.OWNER_CHAT_ID);
  await touchStoreUser({ id: '70041', first_name: 'Dewi' }, { env: f.env, now: '2027-01-01T09:00:00.000Z', updateId: 's-2', isStart: true });
  await touchStoreUser({ id: '70042', first_name: 'Budi' }, { env: f.env, now: '2027-01-01T09:00:00.000Z', updateId: 's-3', isStart: true });
  const ask = await ownerUpdate(makeUpdate('/give kode 70041 15000 HADIAHD', { chatId }), f.opts);
  assert.match(ask.answer, /KHUSUS user 70041/);
  const done = await ownerUpdate(makeUpdate('ya', { chatId }), f.opts);
  assert.match(done.answer, /Kode HADIAHD siap/);
  const { redeemStoreVoucher } = await import('./store-state.js');
  await assert.rejects(redeemStoreVoucher({ userId: '70042', code: 'HADIAHD', updateId: 'x-1', env: f.env, now: '2027-01-01T10:00:00.000Z' }), /khusus untuk akun tertentu/, 'kode give tidak bisa dipakai user lain');
  const benar = await redeemStoreVoucher({ userId: '70041', code: 'HADIAHD', updateId: 'x-2', env: f.env, now: '2027-01-01T10:01:00.000Z' });
  assert.equal(benar.amountIDR, 15000);
  await f.cleanup();
});

test('batch 2: /anime owner-only, kirim foto + kredit artist, kegagalan tidak diklaim berhasil', async () => {
  resetOwnerFlows(); resetAnimeCooldowns(); resetAnimeCategoryCache();
  const f = await adminFixture(3005);
  const chatId = Number(f.env.OWNER_CHAT_ID);
  const list = await ownerUpdate(makeUpdate('/animes', { chatId }), f.opts);
  assert.match(list.answer, /waifu/);
  const foto = await ownerUpdate(makeUpdate('/anime waifu', { chatId }), f.opts);
  assert.match(foto.answer, /Foto anime terkirim/);
  assert.equal(f.media.length, 1);
  const [target, payload] = f.media[0];
  assert.equal(String(target), String(chatId));
  assert.equal(payload.method, 'sendPhoto');
  assert.match(payload.caption, /Artist: maru/);
  assert.match(payload.caption, /nekos\.best/);
  // cooldown: permintaan berikutnya langsung ditahan, tanpa memanggil sumber
  const cepat = await ownerUpdate(makeUpdate('/anime neko', { chatId }), f.opts);
  assert.match(cepat.answer, /Tunggu \d+ detik/);
  // gagal unduh: tidak ada media baru, pesan jujur
  const g = await adminFixture(3006);
  resetAnimeCooldowns();
  const rusak = await ownerUpdate(makeUpdate('/anime waifu', { chatId: Number(g.env.OWNER_CHAT_ID) }), { ...g.opts, fetchImpl: animeFetch({ failImage: true }) });
  assert.match(rusak.answer, /Foto gagal diunduh|Sumber tidak mengirim hasil|Fotо? ?gagal/i);
  assert.equal(g.media.length, 0, 'foto yang gagal unduh tidak pernah dikirim/pura-pura sukses');
  // kategori tidak dikenal
  const r = await adminFixture(3007);
  resetAnimeCooldowns(); resetAnimeCategoryCache();
  const asing = await ownerUpdate(makeUpdate('/anime pinterest', { chatId: Number(r.env.OWNER_CHAT_ID) }), r.opts);
  assert.match(asing.answer, /tidak ada di sumber|Nama kategori tidak valid/);
  assert.equal(r.media.length, 0);
  // chat selain owner tidak dilayani sama sekali
  const stranger = await ownerUpdate(makeUpdate('/anime waifu', { chatId: 9999 }), { ...f.opts, env: f.env });
  assert.equal(stranger.ignored, true);
  await f.cleanup(); await g.cleanup(); await r.cleanup();
});

test('batch 2: /reqanime jujur saat sumber Jikan tidak bisa dihubungi', async () => {
  resetOwnerFlows(); resetAnimeCooldowns();
  const f = await adminFixture(3008);
  const chatId = Number(f.env.OWNER_CHAT_ID);
  const result = await ownerUpdate(makeUpdate('/reqanime Sayuri', { chatId }), { ...f.opts, fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); } });
  assert.match(result.answer, /tidak bisa dihubungi dari server|Jikan/);
  assert.equal(f.media.length, 0);
  const short = await ownerUpdate(makeUpdate('/reqanime a', { chatId }), f.opts);
  assert.match(short.answer, /nama karakter/i);
  await f.cleanup();
});

test('regresi bug: Langkah 2/4 menerima angka bulat valid (1000/10000/1000000) dan lanjut ke Langkah 3', async () => {
  resetOwnerFlows();
  const f = await adminFixture(3011);
  const chatId = Number(f.env.OWNER_CHAT_ID);
  for (const [nominal, lanjut] of [['10000', true], ['1000', true], ['1000000', true]]) {
    resetOwnerFlows();
    await ownerUpdate(makeUpdate('/addcode', { chatId }), f.opts);
    const step = await ownerUpdate(makeUpdate('saldo', { chatId }), f.opts);
    assert.match(step.answer, /Langkah 2\/4/, 'wizard harus mulai dari Langkah 2 untuk saldo');
    const next = await ownerUpdate(makeUpdate(nominal, { chatId }), f.opts);
    if (lanjut) {
      assert.match(next.answer, /Langkah 3\/4/, `nominal ${nominal} harus diterima dan lanjut Langkah 3`);
      assert.doesNotMatch(next.answer, /ditolak/i, 'angka bulat valid tidak boleh ditolak');
    }
  }
  await f.cleanup();
});

test('regresi bug: Langkah 2/4 menolak 999 / 10.000 / abc dengan pesan yang menjelaskan', async () => {
  resetOwnerFlows();
  const f = await adminFixture(3012);
  const chatId = Number(f.env.OWNER_CHAT_ID);
  const cases = [['999', /minimal Rp1\.000/], ['10.000', /pemisah ribuan.*Tulis 10000/s], ['abc', /harus angka bulat/], ['10rb', /harus angka bulat penuh/]];
  for (const [input, pattern] of cases) {
    resetOwnerFlows();
    await ownerUpdate(makeUpdate('/addcode', { chatId }), f.opts);
    await ownerUpdate(makeUpdate('saldo', { chatId }), f.opts);
    const reject = await ownerUpdate(makeUpdate(input, { chatId }), f.opts);
    assert.match(reject.answer, pattern, `input "${input}" harus ditolak dengan alasan`);
    assert.match(reject.answer, /kirim angka lagi|batal/, 'wizard harus tetap buka, bukan hilang');
    // masih bisa diperbaiki tanpa mengulang dari awal
    const recover = await ownerUpdate(makeUpdate('10000', { chatId }), f.opts);
    assert.match(recover.answer, /Langkah 3\/4/, 'setelah input valid wizard lanjut, tidak restart');
  }
  await f.cleanup();
});

test('/kode alias: list kosong, tambah (2 urutan token), hapus, dan nominal divalidasi', async () => {
  resetOwnerFlows();
  const f = await adminFixture(3013);
  const chatId = Number(f.env.OWNER_CHAT_ID);
  const kosong = await ownerUpdate(makeUpdate('/kode list', { chatId }), f.opts);
  assert.match(kosong.answer, /belum ada kode voucher tersimpan/);
  const tambah = await ownerUpdate(makeUpdate('/kode tambah BONUS5K saldo 10000 5', { chatId }), f.opts);
  assert.match(tambah.answer, /Kode BONUS5K tersimpan/, 'bentuk <KODE> <jenis> harus jalan');
  const bolak = await ownerUpdate(makeUpdate('/kode saldo HEMAT9K 25000', { chatId }), f.opts);
  assert.match(bolak.answer, /Kode HEMAT9K tersimpan/, 'bentuk <jenis> <KODE> juga jalan');
  const salah = await ownerUpdate(makeUpdate('/kode tambah RUSAK saldo 999', { chatId }), f.opts);
  assert.match(salah.answer, /minimal Rp1\.000|Nominal|Gagal/, 'nominal tetap divalidasi lewat /kode');
  const daftar = await ownerUpdate(makeUpdate('/kode list', { chatId }), f.opts);
  assert.match(daftar.answer, /BONUS5K/);
  assert.match(daftar.answer, /HEMAT9K/);
  const hapus = await ownerUpdate(makeUpdate('/kode hapus BONUS5K', { chatId }), f.opts);
  assert.match(hapus.answer, /dihapus/);
  const takDikenal = await ownerUpdate(makeUpdate('/kode NGENTANG', { chatId }), f.opts);
  assert.match(takDikenal.answer, /tidak ditemukan/);
  const helper = await ownerUpdate(makeUpdate('/kode', { chatId }), f.opts);
  assert.match(helper.answer, /Langkah 1\/4|\/kode list/);
  await f.cleanup();
});
