import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHostThrottle, retryPolicy, backoffDelayMs, formatWait, hostOf, throttleKey, estimateQueueWaitMs,
} from './download-throttle.js';

const clock = start => {
  let at = start;
  return {
    now: () => at,
    advance: ms => { at += ms; return at; },
  };
};

test('hostOf + throttleKey: subdomain & short-link masuk satu keluarga situs', () => {
  assert.equal(hostOf('https://www.youtube.com/watch?v=x'), 'www.youtube.com');
  assert.equal(throttleKey('https://www.youtube.com/watch?v=x'), 'youtube.com');
  assert.equal(throttleKey('https://youtu.be/b'), 'youtube.com', 'short-link tidak boleh jadi celah lewati cooldown');
  assert.equal(throttleKey('https://m.youtube.com/watch?v=c'), 'youtube.com');
  assert.equal(throttleKey('https://vt.tiktok.com/zz'), 'tiktok.com');
  assert.equal(throttleKey('https://x.com/a'), 'twitter.com');
  assert.equal(throttleKey('bukan url'), '');
  assert.equal(hostOf('bukan url'), '');
  assert.equal(throttleKey('https://example.com/a'), 'example.com');
  assert.equal(formatWait(0), 'beberapa saat');
  assert.equal(formatWait(45_000), '45 detik');
  assert.equal(formatWait(135_000), '2 menit 15 detik');
  assert.equal(formatWait(120_000), '2 menit');
});

test('cooldown 403 dipasang per-host dan tidak menular ke host lain', () => {
  const t = clock(1_000);
  const throttle = createHostThrottle({ env: {}, now: t.now, logger: () => {} });
  const wait = throttle.recordFailure('https://www.youtube.com/watch?v=a', 'BLOCKED_403');
  assert.equal(wait, 60_000);
  assert.equal(throttle.remainingMs('https://youtu.be/b', t.now()), 60_000);
  assert.equal(throttle.remainingMs('https://vt.tiktok.com/zz', t.now()), 0, 'host lain tidak ikut diblokir');
  assert.deepEqual(throttle.active(t.now()).map(row => [row.host, row.kind]), [['youtube.com', 'BLOCKED_403']]);
  t.advance(59_000);
  assert.equal(throttle.remainingMs('https://youtu.be/b', t.now()), 1000);
  t.advance(2000);
  assert.equal(throttle.remainingMs('https://youtu.be/b', t.now()), 0, 'habis cooldown = bebas lagi');
  assert.deepEqual(throttle.active(t.now()), []);
});

test('RATE_LIMIT lebih panjang dari NETWORK, SIZE_LIMIT tanpa cooldown, hits menumpuk', () => {
  const t = clock(0);
  const throttle = createHostThrottle({ env: {}, now: t.now });
  assert.ok(throttle.recordFailure('https://satu.example/a', 'RATE_LIMIT') > throttle.recordFailure('https://dua.example/a', 'NETWORK'));
  assert.equal(throttle.recordFailure('https://tiga.example/a', 'SIZE_LIMIT'), 0, 'kebesaran file bukan blokir host');
  throttle.recordFailure('https://satu.example/b', 'RATE_LIMIT');
  const row = throttle.active(t.now()).find(item => item.host === 'satu.example');
  assert.equal(row.hits, 2, 'gagal berulang tercatat (buat pesan yang jujur)');
});

test('sukses menghapus cooldown, reset() membersihkan semua', () => {
  const t = clock(0);
  const throttle = createHostThrottle({ env: {}, now: t.now });
  throttle.recordFailure('https://m.tiktok.com/a', 'BLOCKED_403');
  assert.ok(throttle.remainingMs('https://m.tiktok.com/a', t.now()) > 0);
  throttle.recordSuccess('https://m.tiktok.com/a');
  assert.equal(throttle.remainingMs('https://m.tiktok.com/a', t.now()), 0);
  throttle.recordFailure('https://m.tiktok.com/b', 'BLOCKED_403');
  throttle.reset();
  assert.deepEqual(throttle.active(t.now()), []);
});

test('env mengatur besar cooldown (0 = mati Total)', () => {
  const t = clock(0);
  const tuned = createHostThrottle({ env: { DOWNLOAD_COOLDOWN_MS: '5000' }, now: t.now });
  assert.equal(tuned.recordFailure('https://a.com/1', 'BLOCKED_403'), 5000);
  const off = createHostThrottle({ env: { DOWNLOAD_COOLDOWN_MS: '0' }, now: t.now });
  assert.equal(off.recordFailure('https://a.com/1', 'BLOCKED_403'), 0);
  assert.equal(off.remainingMs('https://a.com/1', t.now()), 0);
  const perKind = createHostThrottle({ env: { DOWNLOAD_COOLDOWN_RATE_LIMIT_MS: '9000' }, now: t.now });
  assert.equal(perKind.recordFailure('https://b.com/1', 'RATE_LIMIT'), 9000);
});

test('map throttle dibatasi supaya RAM 1 GB aman', () => {
  const t = clock(0);
  const throttle = createHostThrottle({ env: {}, now: t.now });
  for (let index = 0; index < 260; index += 1) throttle.recordFailure(`https://host${index}.example/x`, 'RATE_LIMIT');
  assert.ok(throttle.active(t.now()).length <= 200, 'tidak melacak host tanpa batas');
});

test('retryPolicy: hanya sebab yang masuk akal diulang, maksimum 3 percobaan', () => {
  const base = retryPolicy({});
  assert.deepEqual(base.kinds, ['RATE_LIMIT', 'NETWORK']);
  assert.equal(base.attempts, 1);
  assert.ok(base.delayMs >= 0);
  const tuned = retryPolicy({ DOWNLOAD_RETRY_ATTEMPTS: '9', DOWNLOAD_RETRY_DELAY_MS: '90000', DOWNLOAD_RETRY_KINDS: 'network, size_limit' });
  assert.equal(tuned.attempts, 3, 'dibatas 3 supaya tidak membanjiri sumber');
  assert.equal(tuned.delayMs, 60_000);
  assert.deepEqual(tuned.kinds, ['NETWORK', 'SIZE_LIMIT']);
  assert.deepEqual(retryPolicy({ DOWNLOAD_RETRY_KINDS: ' , ' }).kinds, ['RATE_LIMIT', 'NETWORK']);
});

test('backoffDelayMs tumbuh eksponensial lalu mentok, estimateQueueWaitMs masuk akal', () => {
  assert.equal(backoffDelayMs(1, 4000), 4000);
  assert.equal(backoffDelayMs(2, 4000), 8000);
  assert.equal(backoffDelayMs(3, 4000), 16000);
  assert.equal(backoffDelayMs(9, 4000, 30000), 30000);
  assert.equal(backoffDelayMs(0), 4000);
  assert.equal(estimateQueueWaitMs({ position: 0 }), 0);
  assert.equal(estimateQueueWaitMs({ position: 3, avgJobMs: 20000 }), 60000);
  assert.equal(estimateQueueWaitMs({ position: 2 }), 50000);
});
