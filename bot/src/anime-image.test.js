import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAnimeImage } from './anime-image.js';

function apiResponse(pages) {
  return new Response(JSON.stringify({ query: { pages } }), { status: 200, headers: { 'content-type': 'application/json' } });
}
function commonsFile({ title='File:Anime portrait.png', license='CC BY 4.0', artist='<a href="https://commons.wikimedia.org/wiki/User:Artist">Artist &amp; Friend</a>', url='https://upload.wikimedia.org/wikipedia/commons/example.png', mime='image/png' }={}) {
  return { title, imageinfo: [{ mime, thumburl:url, descriptionurl:'https://commons.wikimedia.org/wiki/File:Anime_portrait.png', extmetadata:{ LicenseShortName:{value:license}, LicenseUrl:{value:'https://creativecommons.org/licenses/by/4.0/'}, Artist:{value:artist} } }] };
}

test('fetches a random Wikimedia anime illustration and returns license attribution', async () => {
  const calls=[];
  const fetcher=async(url,options)=>{
    calls.push({url:String(url),options});
    if(String(url).startsWith('https://commons.wikimedia.org/w/api.php?')) return apiResponse({
      1:commonsFile({license:'CC BY-NC 4.0'}),
      2:commonsFile({title:'File:Share-alike image.png',license:'CC BY-SA 4.0'}),
      3:commonsFile({title:'File:Safe anime image.png'}),
      4:commonsFile({title:'File:Vector.svg',mime:'image/svg+xml'}),
    });
    return new Response(new Uint8Array([1,2,3]),{status:200,headers:{'content-type':'image/png'}});
  };
  const image=await fetchAnimeImage({fetcher,rng:()=>0});
  const query=new URL(calls[0].url).searchParams;
  assert.equal(query.get('generator'),'search');
  assert.equal(query.get('gsrnamespace'),'6');
  assert.equal(query.get('gsrsearch'),'anime girl illustration');
  assert.equal(calls.length,2);
  assert.equal(new Headers(calls[0].options.headers).get('user-agent').startsWith('TokoDigitalLina/'),true);
  assert.equal(image.mime,'image/png');
  assert.deepEqual(image.buffer,Buffer.from([1,2,3]));
  assert.equal(image.title,'Safe anime image.png');
  assert.match(image.credit,/Artist & Friend/);
  assert.match(image.credit,/CC BY 4\.0/);
  assert.match(image.credit,/commons\.wikimedia\.org\/wiki\/File:Anime_portrait\.png/);
});

test('reuses the Commons search result pool but rotates to a different licensed image for each menu', async () => {
  const calls=[];
  const fetcher=async(url)=>{
    const value=String(url);
    calls.push(value);
    if(value.startsWith('https://commons.wikimedia.org/w/api.php?')) return apiResponse({
      1:commonsFile({title:'File:First anime.png',url:'https://upload.wikimedia.org/wikipedia/commons/first.png'}),
      2:commonsFile({title:'File:Second anime.png',url:'https://upload.wikimedia.org/wikipedia/commons/second.png'}),
    });
    return new Response(new Uint8Array([1,2,3]),{status:200,headers:{'content-type':'image/png'}});
  };
  const first=await fetchAnimeImage({fetcher,rng:()=>0,now:()=>1000});
  const second=await fetchAnimeImage({fetcher,rng:()=>0,now:()=>1000});
  assert.equal(calls.filter(url=>url.includes('/w/api.php?')).length,1);
  const downloaded=calls.filter(url=>url.includes('upload.wikimedia.org'));
  assert.equal(downloaded.length,2);
  assert.notEqual(downloaded[0],downloaded[1]);
  assert.notEqual(first.title,second.title);
  assert.match(first.credit,/Wikimedia Commons/);
  assert.match(second.credit,/Wikimedia Commons/);
});

test('rejects image URLs outside Wikimedia upload hosts before download', async () => {
  let calls=0;
  const fetcher=async(url)=>{calls++;return apiResponse({1:commonsFile({url:'https://evil.example/image.png'})});};
  await assert.rejects(fetchAnimeImage({fetcher}),/berlisensi terbuka/);
  assert.equal(calls,1);
});

test('rejects non-open licenses and image payloads above the 5 MiB cap', async () => {
  const fetcher=async(url)=>String(url).includes('/w/api.php?')
    ? apiResponse({1:commonsFile({license:'CC BY-NC 4.0'})})
    : new Response('unused',{status:200});
  await assert.rejects(fetchAnimeImage({fetcher}),/berlisensi terbuka/);
  const oversized=async(url)=>String(url).includes('/w/api.php?')
    ? apiResponse({1:commonsFile({license:'CC BY 4.0'})})
    : new Response(new Uint8Array([1]),{status:200,headers:{'content-type':'image/png','content-length':String(5*1024*1024+1)}});
  await assert.rejects(fetchAnimeImage({fetcher:oversized}),/melewati batas ukuran/);
});
