import test from 'node:test';
import assert from 'node:assert/strict';
import { rencanakanTitipan, sidikToken, tokenKembar, jalankanTitipan } from './run-titipan.js';

const TOKO = '1111111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const MILIK = '2222222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

test('hanya bot aktif bertoken yang direncanakan, sisanya dilewati dengan alasan', () => {
  const { rencana, dilewati } = rencanakanTitipan({
    env: {},
    bots: [
      { slug: 'bot-aktif', name: 'Aktif', buyerId: '22', status: 'aktif', tokenTersimpan: true },
      { slug: 'bot-jeda', status: 'jeda', tokenTersimpan: true },
      { slug: 'bot-cabut', status: 'cabut', tokenTersimpan: true },
      { slug: 'bot-belum-token', status: 'aktif', tokenTersimpan: false },
      { slug: 'bot-aktif', status: 'aktif', tokenTersimpan: true },
      { slug: '', status: 'aktif', tokenTersimpan: true },
    ],
  });
  assert.deepEqual(rencana.map(b => b.slug), ['bot-aktif']);
  assert.deepEqual(dilewati.map(b => b.alasan).sort(), ['duplikat-di-registry', 'status-cabut', 'status-jeda', 'token-belum-ada']);
});

test('entry per bot dipakai bila ada, tapi jalur di luar repo atau absolut ditolak', () => {
  const custom = rencanakanTitipan({ env: {}, bots: [{ slug: 'a', status: 'aktif', tokenTersimpan: true, entry: 'telegram/poller.js' }] });
  assert.equal(custom.rencana[0].entry, 'telegram/poller.js');
  const defaultnya = rencanakanTitipan({ env: { TITIPAN_ENTRY_SCRIPT: 'telegram/store-poller.js' }, bots: [{ slug: 'a', status: 'aktif', tokenTersimpan: true }] });
  assert.equal(defaultnya.rencana[0].entry, 'telegram/store-poller.js');
  const bahaya = rencanakanTitipan({ env: {}, bots: [{ slug: 'a', status: 'aktif', tokenTersimpan: true, entry: '../../../etc/passwd' }] });
  assert.equal(bahaya.rencana.length, 0);
  assert.deepEqual(bahaya.dilewati[0].alasan, 'entry-tidak-aman');
  const absolut = rencanakanTitipan({ env: {}, bots: [{ slug: 'a', status: 'aktif', tokenTersimpan: true, entry: '/usr/share/nodejs/index.js' }] });
  assert.equal(absolut.rencana.length, 0);
});

test('token bot titipan yang kembar dengan token bot toko tidak pernah di-spawn', async () => {
  const spawned = [];
  const jejak = [];
  const catat = (level) => (teks) => jejak.push(`${level}:${teks}`);
  const logger = { log: catat('log'), warn: catat('warn'), error: catat('error') };
  const hasil = await jalankanTitipan({
    env: { TELEGRAM_STORE_BOT_TOKEN: TOKO },
    logger,
    spawnImpl: (exec, argv, opts) => { spawned.push(opts.env); return { on() {}, kill() {}, exitCode: null }; },
    daftarImpl: async () => [
      { slug: 'bot-kembar', status: 'aktif', tokenTersimpan: true },
      { slug: 'bot-betul', status: 'aktif', tokenTersimpan: true },
    ],
    bacaImpl: async (slug) => ({ token: slug === 'bot-kembar' ? TOKO : MILIK, name: slug }),
    gagalImpl: async () => ({ ok: true }),
  });
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].TITIPAN_SLUG, 'bot-betul');
  assert.equal(spawned[0].TELEGRAM_STORE_BOT_TOKEN, MILIK);
  assert.ok(tokenKembar(TOKO, ` ${TOKO} `));
  assert.equal(tokenKembar(TOKO, MILIK), false);
  assert.equal(sidikToken(TOKO).length, 16);
  assert.equal(jejak.join('\n').includes(TOKO), false, 'log tidak boleh memuat token toko');
  assert.equal(jejak.join('\n').includes(MILIK), false, 'log tidak boleh memuat token titipan');
  assert.ok(jejak.some(l => l.includes('token disembunyikan') || l.includes('token=')));
});

test('tanpa bot titipan sama sekali tidak ada child yang di-spawn', async () => {
  let dipanggil = 0;
  const hasil = await jalankanTitipan({
    env: {},
    logger: { log() {}, warn() {}, error() {} },
    spawnImpl: () => { dipanggil += 1; return { on() {} }; },
    daftarImpl: async () => [],
    bacaImpl: async () => { throw new Error('tidak boleh dipanggil'); },
    gagalImpl: async () => ({ ok: true }),
  });
  assert.equal(dipanggil, 0);
  assert.equal(hasil.anak.length, 0);
});
