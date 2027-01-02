import { validSource } from './naze-api.js';

const timeout=10000;
function cleanTitle(value){return String(value||'').replace(/\[[^\]]*\]|\([^)]*(official|video|audio|lyrics|visualizer)[^)]*\)/ig,' ').replace(/\b(official video|official audio|lyrics|lyric video|visualizer|mv|hd)\b/ig,' ').replace(/\s+/g,' ').trim();}
export async function getSourceMetadata(sourceUrl,{fetchImpl=fetch}={}){
  let source;
  try{source=new URL(validSource(sourceUrl));}catch{return{title:'',artist:''};}
  let endpoint='';
  if(source.hostname==='youtu.be'||source.hostname.endsWith('youtube.com')) endpoint=`https://www.youtube.com/oembed?url=${encodeURIComponent(source.href)}&format=json`;
  else if(source.hostname==='tiktok.com'||source.hostname.endsWith('.tiktok.com')) endpoint=`https://www.tiktok.com/oembed?url=${encodeURIComponent(source.href)}`;
  if(!endpoint)return{title:'',artist:''};
  try{const response=await fetchImpl(endpoint,{signal:AbortSignal.timeout(timeout),redirect:'error'});if(!response.ok)return{title:'',artist:''};const data=await response.json();return{title:cleanTitle(data.title),artist:String(data.author_name||'').trim(),platform:source.hostname.includes('tiktok')?'TikTok':'YouTube'};}catch{return{title:'',artist:'',platform:source.hostname.includes('tiktok')?'TikTok':'YouTube'};}
}
export async function getTimedLyrics(sourceUrl,{fetchImpl=fetch,title='',artist='',durationSeconds=null,plainText='',env=process.env,allowEstimated=true}={}){
  // Metadata dari hasil unduhan lebih akurat daripada oEmbed (yang bisa gagal di IP datacenter),
  // jadi dipakai dulu; oEmbed cuma cadangan.
  const metadata = { title: String(title||'').trim(), artist: String(artist||'').trim() };
  if(!metadata.title){
    const fallback = await getSourceMetadata(sourceUrl,{fetchImpl});
    metadata.title = fallback.title; metadata.artist = metadata.artist || fallback.artist;
  }
  const lyrics = await import('./lyrics.js');
  const result = await lyrics.resolveLyrics({
    title: metadata.title, artist: metadata.artist,
    durationSeconds: Number.isFinite(Number(durationSeconds)) && Number(durationSeconds) > 0 ? Number(durationSeconds) : null,
    plainText, fetchImpl, env, allowEstimated,
  });
  return { ...metadata, ...result, lrc: result.lrc || null, platform: /tiktok/i.test(String(sourceUrl||'')) ? 'TikTok' : 'YouTube' };
}
export { lrcFilename } from './lyrics.js';
