import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  attachStorePaymentProof, claimStoreDepositPayment, claimStoreOrderPayment, createStoreDeposit,
  createStoreOrder, createStoreTransfer, getAvailableStoreStock, getStoreBalance, getStorePrice,
  reviewStoreDeposit, reviewStoreOrder, reviewStoreTransfer, setStoreStock, storeOrderInfo, touchStoreUser,
  recordDownloadHistory, listDownloadHistory, deleteDownloadHistory, sweepDownloadFiles,
} from './store-state.js';

async function fixture(extra={}) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nila-store-state-'));
  const env={TELEGRAM_STORE_DATA_PATH:path.join(dir,'telegram-store.json'),OWNER_CHAT_ID:'9001',...extra};
  return {env,cleanup:()=>fs.rm(dir,{recursive:true,force:true})};
}
async function user(env,id,name='Test') { return touchStoreUser({id,first_name:name},{env,now:'2026-12-30T10:00:00.000Z',updateId:`start-${id}`,isStart:true}); }

test('Free is exactly Rp0 for each supported duration and requires configured stock, not payment settings',async t=>{
  const f=await fixture({STORE_STOCK_JSON:'{"telegram":{"free":1}}'});t.after(f.cleanup);
  await user(f.env,'1');
  assert.equal(getStorePrice({env:f.env,plan:'telegram',tier:'free',days:50}).amount,0);
  assert.equal(getStorePrice({env:f.env,plan:'telegram',tier:'standard',days:25}).amount,null);
  assert.equal((await getAvailableStoreStock('telegram','free',{env:f.env})).available,1);
  const r=await createStoreOrder({userId:'1',plan:'telegram',tier:'free',days:50,paymentMethod:'Gratis',updateId:'free-order',env:f.env});
  assert.equal(r.order.priceIDR,0);assert.equal(r.order.paymentMethod,'Gratis');assert.equal(r.order.status,'menunggu_owner');assert.equal(r.order.paymentDestination,'');
  assert.equal((await getAvailableStoreStock('telegram','free',{env:f.env})).available,0);
  const duplicate=await createStoreOrder({userId:'1',plan:'telegram',tier:'free',days:50,paymentMethod:'Gratis',updateId:'free-order',env:f.env});
  assert.equal(duplicate.duplicate,true);assert.equal(duplicate.order.id,r.order.id);
});

test('paid order requires explicit locked duration price, stock and payment destination',async t=>{
  const f=await fixture();t.after(f.cleanup);await user(f.env,'2');
  await assert.rejects(createStoreOrder({userId:'2',plan:'telegram',tier:'standard',days:25,paymentMethod:'DANA',updateId:'missing',env:f.env}),/Harga/);
  f.env.STORE_PRICING_ENABLED='1';f.env.STORE_DURATION_PRICES_JSON='{"telegram":{"standard":{"25":8000}}}';f.env.STORE_STOCK_JSON='{"telegram":{"standard":1}}';
  await assert.rejects(createStoreOrder({userId:'2',plan:'telegram',tier:'standard',days:25,paymentMethod:'DANA',updateId:'no-number',env:f.env}),/Nomor tujuan/);
  f.env.STORE_DANA_PHONE='081234567890';
  const r=await createStoreOrder({userId:'2',plan:'telegram',tier:'standard',days:25,paymentMethod:'DANA',updateId:'paid',env:f.env});
  assert.equal(r.order.priceIDR,8000);assert.equal(r.order.status,'menunggu_pembayaran');assert.equal(r.order.paymentDestination,'081234567890');
});

test('payment claim, proof, owner approval, activation and loyalty are idempotent',async t=>{
  const f=await fixture({STORE_PRICING_ENABLED:'1',STORE_DURATION_PRICES_JSON:'{"telegram":{"standard":{"25":8000}}}',STORE_STOCK_JSON:'{"telegram":{"standard":1}}',STORE_DANA_PHONE:'081234567890'});t.after(f.cleanup);await user(f.env,'3');
  const {order}=await createStoreOrder({userId:'3',plan:'telegram',tier:'standard',days:25,paymentMethod:'DANA',updateId:'o1',env:f.env});
  const claim=await claimStoreOrderPayment(order.id,'3','claim1',{env:f.env});assert.equal(claim.changed,true);
  const proof=await attachStorePaymentProof({userId:'3',updateId:'proof1',messageId:42,fileId:'opaque-telegram-file',mediaType:'photo',fileSize:1000,env:f.env});assert.equal(proof.entity,'order');
  assert.equal((await storeOrderInfo(order.id,{env:f.env})).proof.messageId,42);
  assert.equal((await reviewStoreOrder(order.id,'approve','other',{env:f.env}).catch(e=>({error:e}))).error.message,'Akses owner ditolak.');
  assert.equal((await reviewStoreOrder(order.id,'approve','9001',{env:f.env})).order.status,'disetujui_manual');
  assert.equal((await getStoreBalance('3',{env:f.env})).loyaltyPoints,0);
  const first=await reviewStoreOrder(order.id,'activate','9001',{env:f.env});assert.equal(first.order.loyaltyAwarded,true);
  const second=await reviewStoreOrder(order.id,'activate','9001',{env:f.env});assert.equal(second.changed,false);
  assert.equal((await getStoreBalance('3',{env:f.env})).loyaltyPoints,1);
});

test('verified deposit credits balance and one point exactly once',async t=>{
  const f=await fixture({STORE_PRICING_ENABLED:'1',STORE_DANA_PHONE:'081234567890'});t.after(f.cleanup);await user(f.env,'4');
  const {deposit}=await createStoreDeposit({userId:'4',amountIDR:10000,paymentMethod:'DANA',updateId:'d1',env:f.env});
  await claimStoreDepositPayment(deposit.id,'4','claim-d1',{env:f.env});
  await attachStorePaymentProof({userId:'4',updateId:'proof-d1',messageId:51,fileId:'receipt-file',mediaType:'document',fileSize:2000,env:f.env});
  const approved=await reviewStoreDeposit(deposit.id,'approve','9001',{env:f.env});assert.equal(approved.deposit.loyaltyAwarded,true);
  await reviewStoreDeposit(deposit.id,'approve','9001',{env:f.env});
  assert.deepEqual(await getStoreBalance('4',{env:f.env}),{balanceIDR:10000,availableIDR:10000,heldIDR:0,loyaltyPoints:1});
});

test('transfers reserve available balance, prevent negative balance and apply idempotently',async t=>{
  const f=await fixture({STORE_PRICING_ENABLED:'1',STORE_GOPAY_PHONE:'081234567890'});t.after(f.cleanup);await user(f.env,'5');await user(f.env,'6');
  const {deposit}=await createStoreDeposit({userId:'5',amountIDR:3000,paymentMethod:'GoPay',updateId:'d2',env:f.env});await claimStoreDepositPayment(deposit.id,'5','cd2',{env:f.env});await reviewStoreDeposit(deposit.id,'approve','9001',{env:f.env});
  const {transfer}=await createStoreTransfer({senderId:'5',receiverId:'6',amountIDR:2000,updateId:'t1',env:f.env});
  await assert.rejects(createStoreTransfer({senderId:'5',receiverId:'6',amountIDR:2000,updateId:'t2',env:f.env}),/tidak cukup/);
  assert.equal((await getStoreBalance('5',{env:f.env})).availableIDR,1000);
  await reviewStoreTransfer(transfer.id,'approve','9001',{env:f.env});
  await reviewStoreTransfer(transfer.id,'approve','9001',{env:f.env});
  assert.equal((await getStoreBalance('5',{env:f.env})).balanceIDR,1000);assert.equal((await getStoreBalance('6',{env:f.env})).balanceIDR,2000);
  const {transfer:rejected}=await createStoreTransfer({senderId:'5',receiverId:'6',amountIDR:1000,updateId:'t3',env:f.env});await reviewStoreTransfer(rejected.id,'reject','9001',{env:f.env});
  assert.equal((await getStoreBalance('5',{env:f.env})).availableIDR,1000);
});

test('concurrent Free requests cannot exceed configured stock',async t=>{
  const f=await fixture({STORE_STOCK_JSON:'{"telegram":{"free":1}}'});t.after(f.cleanup);await user(f.env,'7');await user(f.env,'8');
  const results=await Promise.allSettled(['7','8'].map((id,i)=>createStoreOrder({userId:id,plan:'telegram',tier:'free',days:25,paymentMethod:'Gratis',updateId:`c${i}`,env:f.env})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
});


test('owner stock settings persist safely and affect live availability; other actors are denied', async t => {
  const f = await fixture({ STORE_STOCK_JSON: '{\"telegram\":{\"free\":2}}' }); t.after(f.cleanup);
  f.env.TELEGRAM_STORE_SETTINGS_PATH = path.join(path.dirname(f.env.TELEGRAM_STORE_DATA_PATH), 'settings.json');
  assert.equal((await getAvailableStoreStock('telegram', 'free', { env: f.env })).available, 2);
  await assert.rejects(setStoreStock('telegram', 'free', 0, 'other', { env: f.env }), /Akses owner/);
  const changed = await setStoreStock('telegram', 'free', 5, '9001', { env: f.env, now: '2026-12-31T01:00:00.000Z' });
  assert.deepEqual(changed, { plan: 'telegram', tier: 'free', previous: 2, stock: 5 });
  assert.equal((await getAvailableStoreStock('telegram', 'free', { env: f.env })).available, 5);
  const saved = JSON.parse(await fs.readFile(f.env.TELEGRAM_STORE_SETTINGS_PATH, 'utf8'));
  assert.equal(saved.stock.telegram.free, 5); assert.equal(saved.audit.at(-1).actor, '9001');
  assert.equal((await fs.stat(f.env.TELEGRAM_STORE_SETTINGS_PATH)).mode & 0o077, 0);
});

// --- riwayat + hapus file unduhan (permintaan user: hapus permanen, aman, hanya milik sendiri) ---
async function histFixture() {
  const f = await fixture();
  const root = path.join(path.dirname(f.env.TELEGRAM_STORE_DATA_PATH), 'downloads');
  await fs.mkdir(path.join(root, 'outbox'), { recursive: true });
  return { ...f, root, env: { ...f.env, DOWNLOAD_ROOT_DIR: root } };
}
function fakeFs(root) {
  const removed = [];
  return { removed, removeFile: async file => {
    const target = path.resolve(file);
    if (target !== path.resolve(root) && !target.startsWith(`${path.resolve(root)}${path.sep}`)) throw new Error('di luar folder unduhan');
    await fs.rm(target, { force: true }); removed.push(target); return { removed: true, freedBytes: 4096 };
  } };
}
test('riwayat unduhan hanya menampilkan milik user dan menyimpan file yang tidak terkirim', async t => {
  const f = await histFixture(); t.after(f.cleanup);
  const keep = path.join(f.root, 'outbox', 'besar.mp4'); await fs.writeFile(keep, Buffer.alloc(4096));
  await recordDownloadHistory('7001', [{ kind: 'mp4', status: 'stored', sizeBytes: 4096, path: keep, title: 'Lagu A', source: 'youtube' }], { env: f.env });
  await recordDownloadHistory('7002', [{ kind: 'mp3', status: 'sent', sizeBytes: 2048, title: 'Lagu B', source: 'youtube' }], { env: f.env });
  const mine = await listDownloadHistory('7001', { env: f.env });
  assert.equal(mine.total, 1); assert.equal(mine.storedCount, 1); assert.equal(mine.storedBytes, 4096);
  assert.equal(mine.entries[0].title, 'Lagu A');
  const other = await listDownloadHistory('7002', { env: f.env });
  assert.equal(other.total, 1); assert.equal(other.entries[0].userId, '7002');
  assert.equal(other.entries.some(r => r.title === 'Lagu A'), false, 'riwayat user lain tidak bocor');
});
test('path di luar folder unduhan tidak pernah dicatat sebagai file yang bisa dihapus', async t => {
  const f = await histFixture(); t.after(f.cleanup);
  await recordDownloadHistory('7001', [{ kind: 'mp4', status: 'stored', sizeBytes: 10, path: path.join(path.dirname(f.root), 'telegram-store.json') }], { env: f.env });
  const listed = await listDownloadHistory('7001', { env: f.env });
  assert.equal(listed.entries[0].path, '', 'path asing dibuang');
  assert.equal(listed.storedCount, 0);
});
test('hapus riwayat: file fisik ikut hilang, entri hilang, audit tercatat, user lain tidak kena', async t => {
  const f = await histFixture(); t.after(f.cleanup);
  const mineFile = path.join(f.root, 'outbox', 'milik-7001.mp4'); await fs.writeFile(mineFile, Buffer.alloc(4096));
  const otherFile = path.join(f.root, 'outbox', 'milik-7002.mp4'); await fs.writeFile(otherFile, Buffer.alloc(4096));
  await recordDownloadHistory('7001', [{ kind: 'mp4', status: 'stored', sizeBytes: 4096, path: mineFile }], { env: f.env });
  await recordDownloadHistory('7002', [{ kind: 'mp4', status: 'stored', sizeBytes: 4096, path: otherFile }], { env: f.env });
  const fs2 = fakeFs(f.root);
  const res = await deleteDownloadHistory('7001', 'all', { env: f.env, removeFile: fs2.removeFile });
  assert.equal(res.removedEntries, 1); assert.equal(res.filesDeleted, 1); assert.equal(res.freedBytes, 4096);
  assert.equal(await fs.stat(mineFile).then(() => true, () => false), false, 'file 7001 hilang permanen');
  assert.equal(await fs.stat(otherFile).then(() => true, () => false), true, 'file user lain utuh');
  assert.deepEqual((await listDownloadHistory('7001', { env: f.env })).entries, []);
  assert.equal((await listDownloadHistory('7002', { env: f.env })).total, 1);
  const audit = JSON.parse(await fs.readFile(f.env.TELEGRAM_STORE_DATA_PATH, 'utf8')).auditLog.at(-1);
  assert.equal(audit.action, 'delete_download_history'); assert.equal(String(audit.actor), '7001');
  assert.match(audit.scope, /semua riwayat/);
  assert.equal(audit.entries, 1);
});
test('hapus per nomor hanya menyentuh nomor milik user, nomor kosong diberi pesan', async t => {
  const f = await histFixture(); t.after(f.cleanup);
  const a = path.join(f.root, 'a.mp3'); const b = path.join(f.root, 'b.mp3');
  await fs.writeFile(a, Buffer.alloc(4096)); await fs.writeFile(b, Buffer.alloc(4096));
  await recordDownloadHistory('7001', [{ kind: 'mp3', status: 'stored', sizeBytes: 4096, path: a }, { kind: 'mp3', status: 'stored', sizeBytes: 4096, path: b }], { env: f.env });
  const fs2 = fakeFs(f.root);
  const one = await deleteDownloadHistory('7001', { numbers: [1] }, { env: f.env, removeFile: fs2.removeFile });
  assert.equal(one.removedEntries, 1); assert.equal(one.remaining, 1);
  assert.equal(await fs.stat(a).then(() => true, () => false), false);
  assert.equal(await fs.stat(b).then(() => true, () => false), true);
  const nope = await deleteDownloadHistory('7001', { numbers: [9] }, { env: f.env, removeFile: fs2.removeFile });
  assert.equal(nope.removedEntries, 0); assert.match(nope.note, /tidak ada/i);
  await assert.rejects(deleteDownloadHistory('7001', { numbers: [] }, { env: f.env }), /Nomor riwayat tidak valid/);
});
test('sapu file sisa: tanpa riwayat dan lama dihapus, yang tercatat dan baru dipertahankan', async t => {
  const f = await histFixture(); t.after(f.cleanup);
  const tracked = path.join(f.root, 'outbox', 'tercatat.mp4'); await fs.writeFile(tracked, Buffer.alloc(4096));
  const orphan = path.join(f.root, 'sisa.mp4'); await fs.writeFile(orphan, Buffer.alloc(4096));
  const fresh = path.join(f.root, 'baru.mp4'); await fs.writeFile(fresh, Buffer.alloc(4096));
  await recordDownloadHistory('7001', [{ kind: 'mp4', status: 'stored', sizeBytes: 4096, path: tracked }], { env: f.env });
  const fs2 = fakeFs(f.root);
  const now = Date.now();
  await fs.utimes(orphan, new Date(now - 48 * 3600 * 1000), new Date(now - 48 * 3600 * 1000));
  const res = await sweepDownloadFiles({ env: f.env, downloadRoot: f.root, removeFile: fs2.removeFile,
    listFiles: async () => [{ path: tracked, mtimeMs: now }, { path: orphan, mtimeMs: now - 48 * 3600 * 1000 }, { path: fresh, mtimeMs: now }] });
  assert.equal(res.removedCount, 1, 'hanya file yatim lama yang dihapus');
  assert.equal(res.keptTracked >= 1, true); assert.equal(res.keptYoung >= 1, true);
  assert.equal(await fs.stat(orphan).then(() => true, () => false), false);
  assert.equal(await fs.stat(tracked).then(() => true, () => false), true);
  assert.equal((await listDownloadHistory('7001', { env: f.env })).total, 1, 'riwayat tidak ikut hilang');
});

/* ── Batch 2: /addcode, langganan tier, auto-revoke + grace, grant owner ───────────── */
const {
  addRedeemCode, addStoreBalance, deleteRedeemCode, listRedeemCodes, redeemStoreVoucher,
  grantMembership, getMembership, revokeExpiredMemberships, effectiveDiscountPercent,
  setAnimeAccess, getAnimeAccess, parsePlainAmount, normalizeRupiahInput, normalizeRedeemKey, MEMBERSHIP_TIERS,
} = await import('./store-state.js');

test('/addcode saldo: key divalidasi, nominal bulat, max Rp1.000.000, owner-only, tercatat audit', async t => {
  const f = await fixture(); t.after(f.cleanup);
  await user(f.env, '7001');
  const saved = await addRedeemCode({ code: 'bonus10k', kind: 'saldo', amount: '10000', actorId: '9001', maxUses: 3, note: 'bonus tes' }, { env: f.env, now: '2027-01-01T10:00:00.000Z' });
  assert.equal(saved.code, 'BONUS10K', 'kode disimpan uppercase');
  assert.equal(saved.amountIDR, 10000);
  assert.equal(saved.maxUses, 3);

  await assert.rejects(addRedeemCode({ code: 'x', kind: 'saldo', amount: '10000', actorId: '9001' }, { env: f.env }), /4-40 karakter/);
  await assert.rejects(addRedeemCode({ code: 'KODE!NAKAL', kind: 'saldo', amount: '10000', actorId: '9001' }, { env: f.env }), /4-40 karakter/);
  await assert.rejects(addRedeemCode({ code: 'SALAH', kind: 'saldo', amount: '5.000', actorId: '9001' }, { env: f.env }), /jangan pakai pemisah ribuan/);
  await assert.rejects(addRedeemCode({ code: 'BESAR', kind: 'saldo', amount: '2000000', actorId: '9001' }, { env: f.env }), /maksimal Rp1.000.000/);
  await assert.rejects(addRedeemCode({ code: 'LIAR', kind: 'saldo', amount: '10000', actorId: '1234' }, { env: f.env }), /Akses owner ditolak/);
  await assert.rejects(addRedeemCode({ code: 'BONUS10K', kind: 'saldo', amount: '1000', actorId: '9001' }, { env: f.env }), /sudah ada/);

  const list = await listRedeemCodes({ env: f.env });
  assert.deepEqual(list.map(row => row.code), ['BONUS10K']);
  const db = JSON.parse(await fs.readFile(f.env.TELEGRAM_STORE_DATA_PATH, 'utf8'));
  const audit = db.auditLog.find(row => row.action === 'add_redeem_code');
  assert.equal(audit.actor, '9001');
  assert.equal(audit.ref, 'BONUS10K');
  assert.equal(audit.kind, 'saldo', 'detail audit ikut tersimpan');

  // Redeem: saldo bertambah, duplikat update tidak menghitung dua kali.
  const first = await redeemStoreVoucher({ userId: '7001', code: 'bonus10k', updateId: 'u-1', env: f.env, now: '2027-01-01T11:00:00.000Z' });
  assert.equal(first.ok, true);
  assert.equal(first.amountIDR, 10000);
  assert.equal(first.balanceIDR, 10000);
  await assert.rejects(redeemStoreVoucher({ userId: '7001', code: 'BONUS10K', updateId: 'u-2', env: f.env, now: '2027-01-01T11:01:00.000Z' }), /sudah pernah digunakan akunmu/);
  const replay = await redeemStoreVoucher({ userId: '7001', code: 'BONUS10K', updateId: 'u-1', env: f.env, now: '2027-01-01T11:02:00.000Z' });
  assert.equal(replay.duplicate, true, 'update_id yang sama tidak boleh menambah saldo dua kali');
  assert.equal((await getStoreBalance('7001', { env: f.env })).balanceIDR, 10000);
  const redeemed = JSON.parse(await fs.readFile(f.env.TELEGRAM_STORE_DATA_PATH, 'utf8'));
  assert.match(redeemed.auditLog.find(row => row.action === 'redeem_voucher').ref, /^RDM-\d{8}-BONUS10K$/, 'format ref audit RDM-<tgl>-<kode>');

  const removed = await deleteRedeemCode('BONUS10K', '9001', { env: f.env, now: '2027-01-01T12:00:00.000Z' });
  assert.equal(removed.removed, true);
  assert.deepEqual(await listRedeemCodes({ env: f.env }), []);
  assert.equal(normalizeRedeemKey('abc-123_X'), 'ABC-123_X');
  assert.equal(parsePlainAmount('999000'), 999000);
});

test('/addcode TIER: preset Noob/Human/Pro/Sakti, redeem menumpuk, "Off the Kings" tetap nonaktif', async t => {
  const f = await fixture(); t.after(f.cleanup);
  await user(f.env, '7002');
  assert.deepEqual(Object.keys(MEMBERSHIP_TIERS), ['noob', 'human', 'pro', 'sakti', 'kings']);
  assert.equal(MEMBERSHIP_TIERS.pro.discountPercent, 16);
  assert.equal(MEMBERSHIP_TIERS.kings.aktif, false, 'diskon Off the Kings belum dikonfirmasi owner');
  await assert.rejects(addRedeemCode({ code: 'KINGS', kind: 'tier', tier: 'kings', actorId: '9001' }, { env: f.env }), /belum diaktifkan/);

  await addRedeemCode({ code: 'PRO30', kind: 'tier', tier: 'pro', maxUses: 2, actorId: '9001' }, { env: f.env, now: '2027-01-01T10:00:00.000Z' });
  const first = await redeemStoreVoucher({ userId: '7002', code: 'PRO30', updateId: 't-1', env: f.env, now: '2027-01-01T10:00:00.000Z' });
  assert.equal(first.ok, true);
  assert.equal(first.tier, 'pro');
  assert.equal(first.amountIDR, 0, 'kode tier tidak menambah saldo, jadi tidak pernah "berhasil Rp0" yang menyesatkan');
  assert.equal(first.expiresAt, '2027-01-31T10:00:00.000Z');

  // Redeem kedua ditolak (sekali per akun), jadi perpanjangan dilakukan owner via /give tier.
  await assert.rejects(redeemStoreVoucher({ userId: '7002', code: 'PRO30', updateId: 't-2', env: f.env, now: '2027-01-05T10:00:00.000Z' }), /sudah pernah digunakan/);
  const stacked = await grantMembership({ userId: '7002', tier: 'sakti', days: 10, actorId: '9001', env: f.env, now: '2027-01-15T10:00:00.000Z', reason: 'give-give owner' });
  assert.equal(stacked.previousExpiresAt, '2027-01-31T10:00:00.000Z', 'sisa hari pro tidak hilang');
  assert.equal(stacked.expiresAt, '2027-02-10T10:00:00.000Z', '10 hari dihitung dari akhir pro, bukan dari tanggal grant');
  assert.equal(stacked.tier, 'sakti');

  const status = await getMembership('7002', { env: f.env, now: '2027-01-20T10:00:00.000Z' });
  assert.equal(status.active, true);
  assert.equal(status.discountPercent, 28);
  assert.equal(effectiveDiscountPercent({ membership: { tier: 'sakti', expiresAt: '2027-02-10T10:00:00.000Z' } }, '2027-01-20T10:00:00.000Z'), 28);
  assert.equal(effectiveDiscountPercent({ membership: { tier: 'sakti', expiresAt: '2027-01-01T10:00:00.000Z' } }, '2027-01-20T10:00:00.000Z'), 0);
});

test('auto-revoke paket: grace 3 hari, hanya catatan tier yang dibersihkan (file data sesi tak disentuh)', async t => {
  const f = await fixture(); t.after(f.cleanup);
  await user(f.env, '7003');
  await user(f.env, '7004');
  await grantMembership({ userId: '7003', tier: 'human', days: 30, actorId: '9001', env: f.env, now: '2027-01-01T10:00:00.000Z' });
  await grantMembership({ userId: '7004', tier: 'noob', days: 30, actorId: '9001', env: f.env, now: '2027-01-01T10:00:00.000Z' });
  const expiresAt = '2027-01-31T10:00:00.000Z';
  assert.equal((await getMembership('7003', { env: f.env, now: '2027-02-02T10:00:00.000Z' })).active, false, 'lewat tanggal tetap dihitung nonaktif');
  assert.equal((await getMembership('7003', { env: f.env, now: '2027-02-02T10:00:00.000Z' })).graceUntil, new Date(Date.parse(expiresAt) + 3 * 86400000).toISOString());

  // Dalam masa tenggang 3 hari: catatan masih ada (owner masih bisa memperpanjang).
  const inside = await revokeExpiredMemberships({ env: f.env, now: '2027-02-02T10:00:00.000Z' });
  assert.deepEqual(inside.revoked, [], 'grace 3 hari belum lewat, jangan cabut');
  assert.equal(inside.graceDays, 3);

  // Setelah grace: catatan paket hilang, audit tercatat, dan file sesi/pairing tidak disentuh.
  const sessions = path.join(path.dirname(f.env.TELEGRAM_STORE_DATA_PATH), '..', 'wa-pairing.json');
  await fs.writeFile(sessions, JSON.stringify({ pairing: 'jangan-hapus' }), 'utf8');
  const sweep = await revokeExpiredMemberships({ env: f.env, now: '2027-02-04T10:00:00.001Z' });
  assert.deepEqual(sweep.revoked.map(row => row.userId).sort(), ['7003', '7004']);
  assert.equal(await getMembership('7003', { env: f.env, now: '2027-02-05T10:00:00.000Z' }), null);
  const after = JSON.parse(await fs.readFile(f.env.TELEGRAM_STORE_DATA_PATH, 'utf8'));
  assert.equal(after.users.find(u => u.id === '7003').membership, undefined);
  assert.ok(after.auditLog.some(row => row.action === 'membership_revoke' && row.scope === 'catatan-paket-saja'));
  assert.equal(JSON.parse(await fs.readFile(sessions, 'utf8')).pairing, 'jangan-hapus', 'file sesi/pairing di luar store tidak boleh ikut terhapus');
  // Idempotent: sapuan kedua tidak mencabut ulang.
  assert.deepEqual((await revokeExpiredMemberships({ env: f.env, now: '2027-02-10T10:00:00.000Z' })).revoked, []);
});

test('/addcode diskon + grant owner: saldo, akses anime, dan target tak dikenal ditolak', async t => {
  const f = await fixture(); t.after(f.cleanup);
  await user(f.env, '7005');
  await addRedeemCode({ code: 'HEMAT15', kind: 'diskon', percent: '15', days: '30', actorId: '9001' }, { env: f.env, now: '2027-01-01T10:00:00.000Z' });
  await assert.rejects(addRedeemCode({ code: 'DISKNOL', kind: 'diskon', percent: '0', actorId: '9001' }, { env: f.env }), /1-90/);
  await assert.rejects(addRedeemCode({ code: 'DISK95', kind: 'diskon', percent: '95', actorId: '9001' }, { env: f.env }), /1-90/);
  const redeemed = await redeemStoreVoucher({ userId: '7005', code: 'HEMAT15', updateId: 'd-1', env: f.env, now: '2027-01-01T12:00:00.000Z' });
  assert.equal(redeemed.ok, true);
  assert.equal(redeemed.discountPercent, 15);
  assert.equal(effectiveDiscountPercent({ discount: { percent: 15, expiresAt: redeemed.expiresAt } }, '2027-01-02T10:00:00.000Z'), 15);
  assert.equal(effectiveDiscountPercent({ discount: { percent: 15, expiresAt: redeemed.expiresAt } }, '2028-01-02T10:00:00.000Z'), 0);

  // Owner memberi saldo ke user yang pernah kontak; user asing ditolak.
  const saldo = await addStoreBalance('7005', 25000, '9001', { env: f.env, now: '2027-01-01T13:00:00.000Z', reason: 'give-give' });
  assert.equal(saldo.balance, 25000);
  await assert.rejects(addStoreBalance('999999', 25000, '9001', { env: f.env }), /belum pernah menghubungi bot/);
  await assert.rejects(addStoreBalance('7005', 25000, '7005', { env: f.env }), /Akses owner ditolak/);
  await assert.rejects(grantMembership({ userId: '7005', tier: 'pro', actorId: '7005', env: f.env }), /Akses owner ditolak/);

  const access = await setAnimeAccess({ userId: '7005', actorId: '9001', days: 7, env: f.env, now: '2027-01-01T14:00:00.000Z' });
  assert.equal(access.allowed, true);
  assert.equal((await getAnimeAccess('7005', { env: f.env, now: '2027-01-05T14:00:00.000Z' })).allowed, true);
  assert.equal((await getAnimeAccess('7005', { env: f.env, now: '2027-01-20T14:00:00.000Z' })).allowed, false);
  await setAnimeAccess({ userId: '7005', actorId: '9001', allowed: false, env: f.env, now: '2027-01-05T14:00:00.000Z' });
  assert.equal(await getAnimeAccess('7005', { env: f.env, now: '2027-01-05T15:00:00.000Z' }), null);
});

test('kode dari STORE_REDEEM_CODES_JSON tetap bisa dipakai berdampingan dengan /addcode', async t => {
  const f = await fixture({ STORE_REDEEM_CODES_JSON: '{"LAMA5K":{"amountIDR":5000,"maxUses":2}}' }); t.after(f.cleanup);
  await user(f.env, '7006');
  const used = await redeemStoreVoucher({ userId: '7006', code: 'LAMA5K', updateId: 'e-1', env: f.env, now: '2027-01-01T10:00:00.000Z' });
  assert.equal(used.amountIDR, 5000);
  assert.deepEqual((await listRedeemCodes({ env: f.env })).map(r => r.code), ['LAMA5K']);
  await assert.rejects(addRedeemCode({ code: 'LAMA5K', kind: 'saldo', amount: '1000', actorId: '9001', overwrite: true }, { env: f.env }), /STORE_REDEEM_CODES_JSON/);
  const missing = await deleteRedeemCode('LAMA5K', '9001', { env: f.env });
  assert.equal(missing.removed, false);
  assert.match(missing.reason, /STORE_REDEEM_CODES_JSON/);
  // Kode rusak (nominal 0) tidak pernah dilaporkan berhasil.
  const broken = await fixture({ STORE_REDEEM_CODES_JSON: '{"RUSAK":{"amountIDR":0}}' }); t.after(broken.cleanup);
  await user(broken.env, '7007');
  const result = await redeemStoreVoucher({ userId: '7007', code: 'RUSAK', updateId: 'b-1', env: broken.env, now: '2027-01-01T10:00:00.000Z' });
  assert.equal(result.ok, false);
  assert.match(result.error, /nominal saldo kosong/);
});

test('parsePlainAmount: angka bulat valid selalu diterima, pemisah/non-angka ditolak dengan saran', async () => {
  assert.equal(parsePlainAmount('10000'), 10000);
  assert.equal(parsePlainAmount('1000'), 1000);
  assert.equal(parsePlainAmount('1000000'), 1000000);
  assert.equal(parsePlainAmount(' Rp10000 '), 10000, 'prefiks Rp dan spasi boleh');
  assert.equal(parsePlainAmount('10\u00a0000'), 10000, 'spasi/nbsp di dalam angka diabaikan');
  assert.equal(parsePlainAmount('10000\r\n'), 10000, 'baru bawaan telegram di-trim');
  assert.equal(parsePlainAmount('500', { minIDR: 0 }), 500, 'min bisa dilepas untuk give');
  assert.throws(() => parsePlainAmount('999'), /minimal Rp1\.000/);
  assert.throws(() => parsePlainAmount('10.000'), /jangan pakai pemisah ribuan\. Tulis 10000/);
  assert.throws(() => parsePlainAmount('10,000'), /jangan pakai pemisah ribuan/);
  assert.throws(() => parsePlainAmount('abc'), /harus angka bulat/);
  assert.throws(() => parsePlainAmount(''), /kosong/);
  assert.throws(() => parsePlainAmount('10rb'), /harus angka bulat/);
  assert.throws(() => parsePlainAmount('2000000'), /maksimal Rp1\.000\.000 per kode \(tulis 1000000\)/);
});

test('addRedeemCode saldo menolak nominal di bawah minimum yang diumumkan wizard', async t => {
  const f = await fixture(); t.after(f.cleanup);
  await assert.rejects(addRedeemCode({ code: 'KECIL999', kind: 'saldo', amount: '999', actorId: '9001' }, { env: f.env }), /minimal Rp1\.000/);
  const ok = await addRedeemCode({ code: 'PAS1000', kind: 'saldo', amount: '1000', actorId: '9001' }, { env: f.env });
  assert.equal(ok.amountIDR, 1000);
});

test('normalizeRupiahInput (pelanggan, longgar): "Rp10.000" = "10000", desimal ambigu tetap ditolak', async () => {
  assert.equal(normalizeRupiahInput('10000'), 10000);
  assert.equal(normalizeRupiahInput('10.000'), 10000, 'titik ribuan dipahami');
  assert.equal(normalizeRupiahInput('Rp10.000'), 10000);
  assert.equal(normalizeRupiahInput('10 000'), 10000);
  assert.equal(normalizeRupiahInput('1,000,000'), 1000000);
  assert.throws(() => normalizeRupiahInput('10,50'), /harus angka rupiah/);
  assert.throws(() => normalizeRupiahInput('10rb'), /harus angka rupiah/);
  assert.throws(() => normalizeRupiahInput('500'), /minimal Rp1\.000/);
  assert.throws(() => normalizeRupiahInput('20000000'), /maksimal Rp10\.000\.000/);
});
