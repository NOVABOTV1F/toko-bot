import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { channelLimits, getResourceLimits, getQueueStatus, normalizeChannel, queueComparator, withResourceJob } from './resource-queue.js';

const envNames=['SMOKE_TEST_MODE','MEDIA_MAX_INPUT_MB','MEDIA_MAX_DURATION_SEC','RESOURCE_MAX_ACTIVE_JOBS','RESOURCE_MAX_QUEUED_JOBS','MEDIA_MIN_FREE_DISK_MB','RESOURCE_QUEUE_DIR'];
async function withEnv(values,fn){const old=Object.fromEntries(envNames.map(k=>[k,process.env[k]]));for(const k of envNames)delete process.env[k];Object.assign(process.env,values);try{return await fn();}finally{for(const k of envNames){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}}}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('smoke-test media limits cannot be raised by env overrides; disk jobs remain serial with six wait slots',()=>withEnv({SMOKE_TEST_MODE:'1',MEDIA_MAX_INPUT_MB:'80',MEDIA_MAX_DURATION_SEC:'30',RESOURCE_MAX_ACTIVE_JOBS:'2',RESOURCE_MAX_QUEUED_JOBS:'6'},()=>{const limits=getResourceLimits();assert.equal(limits.smokeTest,true);assert.equal(limits.maxInputBytes,8*1024*1024);assert.equal(limits.maxDurationSeconds,5);assert.equal(limits.maxActiveJobs,1);assert.equal(limits.maxQueuedJobs,6);assert.equal(limits.minFreeDiskBytes,180*1024*1024);}));
test('normal mode memakai batas owner: MP3 80 MB dan MP4 180 MB, worker tetap 1',()=>withEnv({SMOKE_TEST_MODE:'0',MEDIA_MAX_INPUT_MB:'100',MEDIA_MAX_DURATION_SEC:'90',RESOURCE_MAX_ACTIVE_JOBS:'10',RESOURCE_MAX_QUEUED_JOBS:'20',MP3_MAX_DURATION_MIN:'70',DOWNLOAD_MAX_MB:'200'},()=>{const limits=getResourceLimits();assert.equal(limits.maxInputBytes,100*1024*1024);assert.equal(limits.maxDurationSeconds,30);assert.equal(limits.maxActiveJobs,1);assert.equal(limits.maxQueuedJobs,20);assert.equal(limits.minFreeDiskBytes,180*1024*1024);assert.equal(limits.maxAudioMinutes,70);assert.equal(limits.maxDownloadMb,200);assert.equal(limits.sendLimitMb,50);assert.equal(limits.maxAudioMb,80);assert.equal(limits.maxAudioBytes,80*1024*1024);assert.equal(limits.maxVideoMb,180);assert.equal(limits.maxVideoBytes,180*1024*1024);assert.equal(limits.sendSafeMb,47);}));
test('env tidak bisa menaikkan batas ukuran di atas kebijakan owner (MP3 80 / MP4 180 / antrean 24), durasi MP3 default bebas',()=>withEnv({SMOKE_TEST_MODE:'0',MEDIA_MAX_INPUT_MB:'5000',RESOURCE_MAX_QUEUED_JOBS:'900',MP3_MAX_DURATION_MIN:'900',MP3_MAX_MB:'500',MP4_MAX_MB:'900',DOWNLOAD_MAX_MB:'900',TELEGRAM_SEND_LIMIT_MB:'900',TELEGRAM_SEND_SAFE_MB:'120'},()=>{const limits=getResourceLimits();assert.equal(limits.maxInputBytes,200*1024*1024);assert.equal(limits.maxQueuedJobs,24);assert.equal(limits.maxAudioMinutes,900);assert.equal(limits.maxDownloadMb,200);assert.equal(limits.sendLimitMb,200);assert.equal(limits.maxAudioMb,80,'MP3 mentok 80 MB');assert.equal(limits.maxVideoMb,180,'MP4 mentok 180 MB');assert.equal(limits.sendSafeMb,50,'target aman tidak boleh melebihi batas kirim');const dflt=getResourceLimits({});assert.equal(dflt.maxInputBytes,80*1024*1024);assert.equal(dflt.maxQueuedJobs,6);assert.equal(dflt.maxAudioMinutes,1440,'default durasi MP3 bebas (24 jam)');assert.equal(dflt.maxAudioMb,80);assert.equal(dflt.maxVideoMb,180);assert.equal(dflt.maxDownloadMb,180);assert.equal(dflt.sendLimitMb,50);}));
test('durasi MP3 boleh dibatasi owner dan tetap dipangkas ke rentang aman, mode smoke memaksa 5 menit',()=>{const custom=getResourceLimits({SMOKE_TEST_MODE:'0',MP3_MAX_DURATION_MIN:'30'});assert.equal(custom.maxAudioMinutes,30);const huge=getResourceLimits({SMOKE_TEST_MODE:'0',MP3_MAX_DURATION_MIN:'999999'});assert.equal(huge.maxAudioMinutes,10080);const smoke=getResourceLimits({SMOKE_TEST_MODE:'1',MP3_MAX_DURATION_MIN:'9999'});assert.equal(smoke.maxAudioMinutes,5);assert.equal(smoke.maxAudioMb,8);assert.equal(smoke.maxVideoMb,8);});
test('batas video dibedakan per channel: Telegram ikut batas standar 50 MB, WhatsApp tetap 180 MB', () => {
  const tg = channelLimits('telegram', { SMOKE_TEST_MODE: '0' });
  const wa = channelLimits('whatsapp', { SMOKE_TEST_MODE: '0' });
  assert.equal(tg.channel, 'telegram');
  assert.equal(wa.channel, 'whatsapp');
  assert.equal(tg.maxVideoMb, 50, 'video Telegram tidak dipaksa 180 MB yang pasti ditolak Bot API');
  assert.equal(tg.sendLimitMb, 50);
  assert.ok(tg.sendSafeMb < tg.sendLimitMb, 'target aman Telegram harus di bawah batas kirim agar selalu muat');
  assert.equal(wa.maxVideoMb, 180, 'jalur WhatsApp mempertahankan target longgar');
  assert.equal(wa.sendLimitMb, 180);
  assert.equal(tg.maxAudioMb, 80, 'target unduhan MP3 tetap 80 MB di kedua channel');
  assert.equal(wa.maxAudioMb, 80);
  assert.equal(wa.sendSafeMb, 180, 'WhatsApp tidak menurunkan kualitas secara paksa');
});

test('channel tidak dikenal dianggap Telegram, owner bisa mengetatkan batas WhatsApp', () => {
  assert.equal(normalizeChannel('WA'), 'whatsapp');
  assert.equal(normalizeChannel('telegram-bot'), 'telegram');
  assert.equal(normalizeChannel('discord'), 'telegram', 'default aman: channel asing memakai batas paling ketat');
  const tight = channelLimits('wa', { SMOKE_TEST_MODE: '0', WA_SEND_LIMIT_MB: '100' });
  assert.equal(tight.sendLimitMb, 100);
  assert.equal(tight.maxVideoMb, 100, 'target MP4 ikut batas yang lebih kecil');
  assert.equal(tight.sendSafeMb, 100);
  const capped = channelLimits('wa', { SMOKE_TEST_MODE: '0', WA_SEND_LIMIT_MB: '3000' });
  assert.equal(capped.sendLimitMb, 2048, 'batas tetap dipangkas ke plafon aman');
  const tgTight = channelLimits('telegram', { SMOKE_TEST_MODE: '0', TELEGRAM_SEND_LIMIT_MB: '40' });
  assert.equal(tgTight.maxVideoMb, 40, 'batas standar Telegram mengikuti TELEGRAM_SEND_LIMIT_MB');
});

test('queued jobs wait FIFO and automatically run when the active job finishes',async()=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nila-resource-'));await withEnv({SMOKE_TEST_MODE:'1',RESOURCE_QUEUE_DIR:dir},async()=>{let release;const gate=new Promise(resolve=>{release=resolve;});let started=[];const first=withResourceJob(async()=>{started.push('first');await gate;return'first';},'first',{diskFreeBytesProvider:async()=>1024**3});while(!started.length)await pause(5);let noticed=[];const second=withResourceJob(async()=>{started.push('second');return'second';},'second',{diskFreeBytesProvider:async()=>1024**3,onQueued:d=>noticed.push(d)});const third=withResourceJob(async()=>{started.push('third');return'third';},'third',{diskFreeBytesProvider:async()=>1024**3});await pause(50);assert.deepEqual(started,['first']);assert.equal(noticed.length,1);assert.equal(noticed[0].reason,'busy');release();assert.equal(await first,'first');assert.equal(await second,'second');assert.equal(await third,'third');assert.deepEqual(started,['first','second','third']);});await fs.rm(dir,{recursive:true,force:true});});
test('low free disk keeps job waiting and continues automatically after space is available',async()=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nila-resource-'));await withEnv({SMOKE_TEST_MODE:'1',RESOURCE_QUEUE_DIR:dir},async()=>{let free=100*1024*1024,notice;let started=false;const job=withResourceJob(async()=>{started=true;return'done';},'large-media',{diskFreeBytesProvider:async()=>free,onQueued:d=>{notice=d;}});for(let i=0;i<100&&!notice;i++)await pause(10);assert.equal(started,false);assert.equal(notice.reason,'disk');assert.equal(notice.minFreeDiskBytes,180*1024*1024);free=300*1024*1024;assert.equal(await job,'done');assert.equal(started,true);});await fs.rm(dir,{recursive:true,force:true});});
test('queue capacity is bounded at six waiting jobs',async()=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nila-resource-'));await withEnv({SMOKE_TEST_MODE:'1',RESOURCE_MAX_QUEUED_JOBS:'1',RESOURCE_QUEUE_DIR:dir},async()=>{let release;const gate=new Promise(resolve=>{release=resolve;});let started=0;const provider=async()=>1024**3;const first=withResourceJob(async()=>{started++;await gate;},'first',{diskFreeBytesProvider:provider});while(started===0)await pause(5);const second=withResourceJob(async()=>{started++;},'second',{diskFreeBytesProvider:provider});await pause(30);await assert.rejects(withResourceJob(async()=>{started++;},'third',{diskFreeBytesProvider:provider}),/antrean media penuh/);release();await first;await second;assert.equal(started,2);});await fs.rm(dir,{recursive:true,force:true});});

test('owner didahulukan secara real-time meskipun job kecil lain datang lebih dulu',async()=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nila-prio-'));await withEnv({SMOKE_TEST_MODE:'0',RESOURCE_QUEUE_DIR:dir,RESOURCE_MAX_QUEUED_JOBS:'12'},async()=>{let release;const gate=new Promise(r=>{release=r;});let started=[];const provider=async()=>1024**3;const first=withResourceJob(async()=>{started.push('first');await gate;},'first',{diskFreeBytesProvider:provider});while(!started.length)await pause(5);
 // job biasa besar masuk lebih dulu, lalu job biasa kecil, lalu job owner
 const big=withResourceJob(async()=>{started.push('big');},'big-normal',{diskFreeBytesProvider:provider,sizeBytes:120*1024*1024});await pause(20);
 const small=withResourceJob(async()=>{started.push('small');},'small-normal',{diskFreeBytesProvider:provider,sizeBytes:2*1024*1024});await pause(20);
 const owner=withResourceJob(async()=>{started.push('owner');},'owner-job',{diskFreeBytesProvider:provider,owner:true,sizeBytes:60*1024*1024});await pause(20);
 const status=await getQueueStatus();
 assert.equal(status.active.label,'first');
 assert.deepEqual(status.waiting.map(r=>r.label),['owner-job','small-normal','big-normal'],'owner dulu, lalu ukuran terkecil, lalu FIFO');
 assert.equal(status.waiting[0].owner,true);
 release();await Promise.all([first,big,small,owner]);
 assert.deepEqual(started.slice(1),['owner','small','big']);
 await fs.rm(dir,{recursive:true,force:true});});});
test('job dengan ukuran sama tetap FIFO dan antrean tidak menolak saat masih ada ruang',async()=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nila-fifo-'));await withEnv({SMOKE_TEST_MODE:'0',RESOURCE_QUEUE_DIR:dir,RESOURCE_MAX_QUEUED_JOBS:'12'},async()=>{let release;const gate=new Promise(r=>{release=r;});let started=[];const provider=async()=>1024**3;const first=withResourceJob(async()=>{started.push('first');await gate;},'first',{diskFreeBytesProvider:provider});while(!started.length)await pause(5);const jobs=[];for(const[n,size]of[['a',5*1024*1024],['b',5*1024*1024],['c',5*1024*1024],['d',1*1024*1024]]){jobs.push(withResourceJob(async()=>{started.push(n);},`job-${n}`,{diskFreeBytesProvider:provider,sizeBytes:size}));await pause(20);}const status=await getQueueStatus();assert.deepEqual(status.waiting.map(r=>r.label),['job-d','job-a','job-b','job-c'],'ukuran terkecil dulu, sisanya FIFO');release();await Promise.all([first,...jobs]);assert.deepEqual(started,['first','d','a','b','c']);await fs.rm(dir,{recursive:true,force:true});});});
test('status antrean melaporkan batas, job aktif, dan ruang disk tanpa membocorkan isi job',async()=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nila-status-'));await withEnv({SMOKE_TEST_MODE:'0',RESOURCE_QUEUE_DIR:dir},async()=>{const status=await getQueueStatus();assert.equal(status.active,null);assert.deepEqual(status.waiting,[]);assert.equal(status.limits.maxActiveJobs,1);assert.ok(Number.isInteger(status.limits.maxQueuedJobs));assert.ok(status.freeDiskBytes===null||Number.isFinite(status.freeDiskBytes));await fs.rm(dir,{recursive:true,force:true});});});
