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
export async function getTimedLyrics(sourceUrl,{fetchImpl=fetch}={}){
  const metadata=await getSourceMetadata(sourceUrl,{fetchImpl});
  if(!metadata.title)return{...metadata,lrc:null};
  try{
    const url=new URL('https://lrclib.net/api/search');
    url.searchParams.set('track_name',metadata.title.slice(0,180));
    if(metadata.artist)url.searchParams.set('artist_name',metadata.artist.slice(0,120));
    const response=await fetchImpl(url,{headers:{'user-agent':'NilaStoreBot/1.0 (timed lyrics lookup)'},signal:AbortSignal.timeout(timeout),redirect:'error'});
    if(!response.ok)return{...metadata,lrc:null};
    const raw=await response.text();if(raw.length>1024*1024)return{...metadata,lrc:null};
    const rows=JSON.parse(raw);
    const match=(Array.isArray(rows)?rows:[]).find(item=>typeof item?.syncedLyrics==='string'&&/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/.test(item.syncedLyrics));
    return{...metadata,title:match?.trackName||metadata.title,artist:match?.artistName||metadata.artist,lrc:match?.syncedLyrics?.slice(0,100000)||null};
  }catch{return{...metadata,lrc:null};}
}
export function lrcFilename(title='lyrics'){
  const safe=String(title).normalize('NFKD').replace(/[^\p{L}\p{N}_ -]/gu,'').trim().replace(/\s+/g,'-').slice(0,60)||'lyrics';
  return `${safe}.lrc`;
}
