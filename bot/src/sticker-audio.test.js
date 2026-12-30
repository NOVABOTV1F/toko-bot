import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createStickerAndAudio } from './sticker-audio.js';

const ffmpeg=process.env.FFMPEG_PATH||'ffmpeg';
function sample(withAudio){const args=['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=black:s=160x120:r=12:d=0.5'];if(withAudio)args.push('-f','lavfi','-i','sine=frequency=440:duration=0.5');args.push('-shortest','-c:v','libx264','-pix_fmt','yuv420p');if(withAudio)args.push('-c:a','aac');args.push('-movflags','+frag_keyframe+empty_moov','-f','mp4','pipe:1');const result=spawnSync(ffmpeg,args,{encoding:null,maxBuffer:2*1024*1024});if(result.error)throw result.error;if(result.status!==0)throw new Error(result.stderr?.toString()||'ffmpeg fixture failed');return result.stdout;}
let available=true;try{const r=spawnSync(ffmpeg,['-version'],{encoding:'utf8'});available=r.status===0;}catch{available=false;}
test('sa turns a short video into a WebP sticker and separate voice audio', {skip:!available}, async()=>{const result=await createStickerAndAudio(sample(true));assert.ok(result.sticker.length>0);assert.equal(result.sticker.subarray(0,4).toString(),'RIFF');assert.ok(result.audio?.length>0);assert.equal(result.audioError,'');});
test('sa keeps the sticker when source video has no audio', {skip:!available}, async()=>{const result=await createStickerAndAudio(sample(false));assert.ok(result.sticker.length>0);assert.equal(result.audio,null);assert.match(result.audioError,/Konversi media gagal/);});
