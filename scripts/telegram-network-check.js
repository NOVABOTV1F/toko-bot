#!/usr/bin/env node
// Pemeriksaan jaringan Telegram yang aman untuk server 1GB RAM.
// Token dibaca dari environment/linadigital.env dan TIDAK PERNAH dicetak.
import './load-env.js';
import dns from 'node:dns/promises';

const BASE = 'https://api.telegram.org';
const masked = token => token ? `${String(token).slice(0, 3)}***(${String(token).length} char)` : '(kosong)';
const label = token => token ? `terisi ${masked(token)}` : 'KOSONG';

function safeError(error) {
  const code = /^[A-Z0-9_]{1,48}$/.test(String(error?.code || '')) ? error.code : '';
  const causeCode = /^[A-Z0-9_]{1,48}$/.test(String(error?.cause?.code || '')) ? error.cause.code : '';
  const syscall = /^[a-z0-9_]{1,24}$/.test(String(error?.cause?.syscall || '')) ? error.cause.syscall : '';
  const message = String(error?.message || 'unknown').replace(/https?:\/\/\S+/gi, '[tautan]').replace(/\b\d{8,10}:[A-Za-z0-9_-]{25,}\b/g, '[token disamarkan]').slice(0, 160);
  return [message, code && code !== message ? `code=${code}` : '', causeCode ? `cause=${causeCode}` : '', syscall ? `syscall=${syscall}` : ''].filter(Boolean).join(' | ');
}

async function call(token, method, payload, timeoutMs) {
  const started = Date.now();
  const response = await fetch(`${BASE}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, ok: data.ok === true, errorCode: data.error_code, ms: Date.now() - started, retryAfter: data.parameters?.retry_after };
}

const results = [];
let failed = false;
const record = (name, ok, detail) => { results.push({ name, ok, detail }); if (!ok) failed = true; };

const ownerToken = String(process.env.TELEGRAM_OWNER_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '').trim();
const storeToken = String(process.env.TELEGRAM_STORE_BOT_TOKEN || '').trim();

console.log('== 1. DNS api.telegram.org ==');
try {
  const addresses = await dns.resolve4('api.telegram.org');
  console.log(`IPv4: ${addresses.slice(0, 4).join(', ')}${addresses.length > 4 ? ' +' : ''}`);
  record('DNS IPv4', addresses.length > 0, `${addresses.length} alamat`);
} catch (error) {
  console.log(`IPv4 gagal: ${safeError(error)}`);
  record('DNS IPv4', false, safeError(error));
}
try {
  const v6 = await dns.resolve6('api.telegram.org');
  console.log(`IPv6: ${v6.length ? v6.slice(0, 3).join(', ') : 'tidak ada (normal di banyak VPS)'}`);
} catch (error) {
  console.log(`IPv6: dilewati (${error?.code || 'tidak tersedia'})`);
}
for (const [name, value] of [['HTTP_PROXY', process.env.HTTP_PROXY || process.env.http_proxy], ['HTTPS_PROXY', process.env.HTTPS_PROXY || process.env.https_proxy], ['NO_PROXY', process.env.NO_PROXY || process.env.no_proxy]]) {
  console.log(`${name}: ${value ? 'terpasang (nilai tidak ditampilkan)' : 'tidak terpasang'}`);
}

console.log('\n== 2. Koneksi singkat (tanpa token) ==');
try {
  const response = await fetch(BASE, { signal: AbortSignal.timeout(10000) });
  console.log(`HTTP ${response.status} (HTTP berapa pun berarti jalur HTTPS hidup)`);
  record('HTTPS ke api.telegram.org', response.status > 0, `HTTP ${response.status}`);
} catch (error) {
  console.log(`Gagal: ${safeError(error)}`);
  record('HTTPS ke api.telegram.org', false, safeError(error));
}

console.log('\n== 3. Kredensial bot (hasil saja, token tidak ditampilkan) ==');
for (const [name, token] of [['bot owner', ownerToken], ['bot toko', storeToken]]) {
  console.log(`${name}: ${label(token)}`);
  if (!token) { record(`getMe ${name}`, false, 'token kosong di env'); continue; }
  try {
    const result = await call(token, 'getMe', {}, 20000);
    console.log(`  getMe -> HTTP ${result.status} ${result.ok ? 'OK' : `error_code=${result.errorCode}`} dalam ${result.ms}ms`);
    record(`getMe ${name}`, result.ok, result.ok ? `valid, ${result.ms}ms` : `HTTP ${result.status}/error_code=${result.errorCode}`);
  } catch (error) {
    console.log(`  getMe -> gagal: ${safeError(error)}`);
    record(`getMe ${name}`, false, safeError(error));
  }
}

console.log('\n== 4. Long-poll vs short-poll (ini penyebab umum "fetch failed") ==');
const probeToken = storeToken || ownerToken;
if (!probeToken) {
  console.log('Dilewati: tidak ada token bot yang terisi.');
} else {
  for (const timeoutSec of [0, 25]) {
    try {
      const result = await call(probeToken, 'getUpdates', { timeout: timeoutSec, limit: 1 }, (timeoutSec * 1000) + 20000);
      const verdict = result.ok ? `OK (${result.ms}ms)` : `HTTP ${result.status} error_code=${result.errorCode} (${result.ms}ms)`;
      console.log(`timeout=${timeoutSec}s -> ${verdict}`);
      if (timeoutSec === 25 && !result.ok && result.errorCode !== 429 && result.status !== 409) record('long-poll 25s', false, verdict);
      else if (timeoutSec === 25) record('long-poll 25s', true, verdict);
    } catch (error) {
      console.log(`timeout=${timeoutSec}s -> GAGAL: ${safeError(error)}`);
      if (timeoutSec === 25) record('long-poll 25s', false, safeError(error));
    }
  }
}

console.log('\n== Ringkasan ==');
for (const row of results) console.log(`${row.ok ? 'LULUS' : 'GAGAL'} · ${row.name} · ${row.detail}`);
if (failed) {
  console.log('\nKesimpulan sementara: ada jalur jaringan/DNS/credential yang bermasalah. Perbaiki bagian berstatus GAGAL di atas, lalu restart dari panel dan kirim /diagnosa-telegram di chat owner.');
  process.exitCode = 1;
} else {
  console.log('\nKesimpulan: semua pemeriksaan lolos. Jika log masih menampilkan "fetch failed", turunkan TELEGRAM_POLL_TIMEOUT_SEC (mis. 20) lalu restart, karena proxy server sering memutus koneksi idle >30 detik.');
}
