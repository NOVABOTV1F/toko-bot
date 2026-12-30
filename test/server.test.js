import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import { createApp } from '../server.js';

async function fixture(t, options = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-store-test-'));
  const app = await createApp({ dataDir, ownerPassword: 'test-owner-password-123', secureCookies: options.secureCookies ?? false, webOrigins: options.webOrigins || '', customerBotCap: options.customerBotCap ?? 2, capacityApprovedCap: options.capacityApprovedCap ?? 2 });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); const base = `http://127.0.0.1:${address.port}`;
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await fs.rm(dataDir, { recursive: true, force: true }); });
  return { base, dataDir };
}
async function json(response) { return response.json(); }
async function createChat(base) {
  const response = await fetch(`${base}/api/conversations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 201); return response.json();
}
async function ownerLogin(base) {
  const response = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-owner-password-123' }) });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

test('health is public and does not expose configuration', async (t) => {
  const { base } = await fixture(t); const response = await fetch(`${base}/api/health`); const data = await json(response);
  assert.equal(response.status, 200); assert.equal(data.ok, true); assert.equal(Object.hasOwn(data, 'env'), false);
});

test('production cookie setting can be marked Secure', async (t) => {
  const { base } = await fixture(t, { secureCookies: true });
  const response = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-owner-password-123' }) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /; Secure(?:;|$)/);
});

test('customer chat requires an unguessable token and owner replies are persistent', async (t) => {
  const { base, dataDir } = await fixture(t); const chat = await createChat(base);
  assert.ok(chat.token.length >= 40);
  const denied = await fetch(`${base}/api/conversations/${chat.id}/messages`); assert.equal(denied.status, 404);
  const sent = await fetch(`${base}/api/conversations/${chat.id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chat.token}` }, body: JSON.stringify({ text: 'Halo owner' }) });
  assert.equal(sent.status, 201);
  const cookie = await ownerLogin(base);
  const reply = await fetch(`${base}/api/admin/conversations/${chat.id}/messages`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Nila-Request': 'owner' }, body: JSON.stringify({ text: 'Halo, ada yang bisa dibantu?' }) });
  assert.equal(reply.status, 201);
  const list = await fetch(`${base}/api/conversations/${chat.id}/messages`, { headers: { Authorization: `Bearer ${chat.token}` } });
  const data = await json(list); assert.equal(data.messages.length, 2); assert.equal(data.messages[1].sender, 'owner');
  const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'store.json'), 'utf8')); assert.equal(saved.conversations[0].messages.length, 2);
});

test('Free checkout is exactly Rp0, needs no wallet, and does not save a payment proof', async (t) => {
  const { base, dataDir } = await fixture(t); const chat = await createChat(base);
  const form = new FormData(); form.set('plan','whatsapp'); form.set('tier','free'); form.set('days','50');
  const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]); form.set('proof',new Blob([png],{type:'image/png'}),'ignored.png');
  const created = await fetch(`${base}/api/conversations/${chat.id}/orders`,{method:'POST',headers:{Authorization:`Bearer ${chat.token}`},body:form});
  assert.equal(created.status,201);const order=await json(created);assert.equal(order.status,'menunggu_owner');assert.equal(order.priceIDR,0);assert.equal(order.tier,'free');
  const cookie=await ownerLogin(base);const listed=await json(await fetch(`${base}/api/admin/orders`,{headers:{Cookie:cookie}}));assert.equal(listed.orders.length,1);assert.equal(Boolean(listed.orders[0].proofAttachmentId),false);
  const saved=JSON.parse(await fs.readFile(path.join(dataDir,'store.json'),'utf8'));assert.equal(saved.attachments.length,0);assert.equal(saved.instances.length,1);assert.equal(saved.instances[0].state,'reserved');
  assert.equal((await fetch(`${base}/api/files/not-a-proof`,{headers:{Cookie:cookie}})).status,404);
  assert.equal((await json(await fetch(`${base}/api/capacity`))).reserved,1);
});

test('paid order proof uploads remain private and require owner review', async (t) => {
  const { base, dataDir } = await fixture(t);const chat=await createChat(base);
  const form=new FormData();form.set('plan','whatsapp');form.set('tier','standard');form.set('days','25');form.set('wallet','DANA');
  const png=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]);form.set('proof',new Blob([png],{type:'image/png'}),'proof.png');
  const created=await fetch(`${base}/api/conversations/${chat.id}/orders`,{method:'POST',headers:{Authorization:`Bearer ${chat.token}`},body:form});
  assert.equal(created.status,201);const order=await json(created);assert.equal(order.status,'perlu_verifikasi');assert.equal(order.priceIDR,9129);assert.equal(order.tier,'standard');
  const cookie=await ownerLogin(base);const listed=await json(await fetch(`${base}/api/admin/orders`,{headers:{Cookie:cookie}}));assert.ok(listed.orders[0].proofAttachmentId);
  const file=await fetch(`${base}/api/files/${listed.orders[0].proofAttachmentId}`,{headers:{Cookie:cookie}});assert.equal(file.status,200);assert.equal(file.headers.get('content-type'),'image/png');
  const files=await fs.readdir(path.join(dataDir,'uploads'));assert.equal(files.length,1);assert.equal((await json(await fetch(`${base}/api/capacity`))).reserved,1);
});

test('owner endpoints require a logged-in session and mutation guard', async (t) => {
  const { base } = await fixture(t);
  const denied = await fetch(`${base}/api/admin/conversations`); assert.equal(denied.status, 401);
  const noCsrf = await fetch(`${base}/api/admin/logout`, { method: 'POST', headers: { Cookie: await ownerLogin(base), 'Content-Type': 'application/json' }, body: '{}' }); assert.equal(noCsrf.status, 403);
});

test('owner customer registry, suspend/restore, revoke confirmation, and audit trail', async (t) => {
  const { base } = await fixture(t); const chat = await createChat(base); const cookie = await ownerLogin(base);
  const form = new FormData(); form.set('plan','whatsapp'); form.set('tier','pro'); form.set('days','25'); form.set('wallet','GoPay');
  const created = await fetch(`${base}/api/conversations/${chat.id}/orders`,{method:'POST',headers:{Authorization:`Bearer ${chat.token}`},body:form}); const order=await json(created);
  const headers={Cookie:cookie,'Content-Type':'application/json','X-Nila-Request':'owner'};
  const patch=async(status,extra={})=>fetch(`${base}/api/admin/orders/${order.id}`,{method:'PATCH',headers,body:JSON.stringify({status,...extra})});
  let data=await json(await fetch(`${base}/api/admin/orders`,{headers:{Cookie:cookie}})); assert.equal(data.customers.length,0);
  assert.equal((await patch('disetujui_manual')).status,200);
  data=await json(await fetch(`${base}/api/admin/orders`,{headers:{Cookie:cookie}})); assert.equal(data.customers.length,1); assert.equal(data.customers[0].status,'disetujui_manual'); assert.ok(data.customers[0].verifiedAt);
  assert.equal((await patch('aktif_manual')).status,200);
  assert.equal((await patch('ditangguhkan_manual')).status,200);
  let capacity=await json(await fetch(`${base}/api/capacity`)); assert.equal(capacity.reserved,1); assert.equal(capacity.active,0);
  assert.equal((await patch('aktif_manual')).status,200);
  assert.equal((await patch('akses_dicabut')).status,400);
  assert.equal((await patch('akses_dicabut',{confirmRevoke:true})).status,200);
  capacity=await json(await fetch(`${base}/api/capacity`)); assert.equal(capacity.reserved,0);
  data=await json(await fetch(`${base}/api/admin/orders`,{headers:{Cookie:cookie}})); assert.equal(data.customers.length,0); assert.ok(data.audit.some(entry=>entry.action==='suspend_access')); assert.ok(data.audit.some(entry=>entry.action==='restore_or_activate')); assert.ok(data.audit.some(entry=>entry.action==='revoke_access'));
  const audit=await json(await fetch(`${base}/api/admin/audit`,{headers:{Cookie:cookie}})); assert.equal(audit.entries.length,5);
});

test('customer deletion removes its chat, Free order, and any related upload', async (t) => {
  const { base, dataDir } = await fixture(t); const chat = await createChat(base);
  const form = new FormData(); form.set('plan', 'telegram'); form.set('tier', 'free'); form.set('days', '25'); form.set('wallet', 'GoPay');
  const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]); form.set('proof', new Blob([png], { type: 'image/png' }), 'proof.png');
  const created = await fetch(`${base}/api/conversations/${chat.id}/orders`, { method: 'POST', headers: { Authorization: `Bearer ${chat.token}` }, body: form }); assert.equal(created.status, 201); const order = await json(created); assert.equal(order.priceIDR, 0); assert.equal(order.status,'menunggu_owner');
  const blockedDelete = await fetch(`${base}/api/conversations/${chat.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${chat.token}` } }); assert.equal(blockedDelete.status, 409);
  const cookie = await ownerLogin(base);
  const active = await fetch(`${base}/api/admin/orders/${order.id}`, { method:'PATCH', headers:{Cookie:cookie,'Content-Type':'application/json','X-Nila-Request':'owner'}, body:JSON.stringify({status:'aktif_manual'}) }); assert.equal(active.status,200);
  const activeCapacity = await json(await fetch(`${base}/api/capacity`)); assert.equal(activeCapacity.active,1); assert.equal(activeCapacity.reserved,1);
  const release = await fetch(`${base}/api/admin/orders/${order.id}`, { method:'PATCH', headers:{Cookie:cookie,'Content-Type':'application/json','X-Nila-Request':'owner'}, body:JSON.stringify({status:'slot_dilepas',confirmRevoke:true}) }); assert.equal(release.status,200);
  const removed = await fetch(`${base}/api/conversations/${chat.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${chat.token}` } }); assert.equal(removed.status, 204);
  assert.equal((await fetch(`${base}/api/conversations/${chat.id}/messages`, { headers: { Authorization: `Bearer ${chat.token}` } })).status, 404);
  const data = JSON.parse(await fs.readFile(path.join(dataDir, 'store.json'), 'utf8')); assert.equal(data.orders.length, 0); assert.equal(data.attachments.length, 0); assert.equal(data.instances.length, 0);
  assert.deepEqual(await fs.readdir(path.join(dataDir, 'uploads')), []);
});


test('package addons produce the confirmed draft totals and non-25-day orders require owner quote', async (t) => {
  const { base } = await fixture(t, { customerBotCap: 4, capacityApprovedCap: 4 }); const chat = await createChat(base); const cookie = await ownerLogin(base);
  for (const [tier, expected] of [['free',0],['standard',9129],['pro',12129],['ultra',14129]]) {
    const form = new FormData(); form.set('plan','whatsapp'); form.set('tier',tier); form.set('days','25'); form.set('wallet','DANA');
    const response = await fetch(`${base}/api/conversations/${chat.id}/orders`,{method:'POST',headers:{Authorization:`Bearer ${chat.token}`},body:form});
    assert.equal(response.status,201); const order=await json(response); assert.equal(order.priceIDR,expected); assert.equal(order.tier,tier);
    const released = await fetch(`${base}/api/admin/orders/${order.id}`, { method:'PATCH', headers:{Cookie:cookie,'Content-Type':'application/json','X-Nila-Request':'owner'}, body:JSON.stringify({status:'slot_dilepas',confirmRevoke:true}) }); assert.equal(released.status,200);
  }
  const custom = new FormData(); custom.set('plan','telegram'); custom.set('tier','ultra'); custom.set('days','30'); custom.set('wallet','GoPay');
  const response = await fetch(`${base}/api/conversations/${chat.id}/orders`,{method:'POST',headers:{Authorization:`Bearer ${chat.token}`},body:custom});
  assert.equal((await json(response)).priceIDR,null);
});


test('capacity hard cap, upgrade gate, concurrent reservations, waitlist, and owner promotion guard', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-capacity-gate-'));
  await assert.rejects(createApp({ dataDir: temp, ownerPassword: 'test-owner-password-123', customerBotCap: 3, capacityApprovedCap: 2 }), /CAPACITY_APPROVED_CAP=3/);
  await fs.rm(temp, { recursive: true, force: true });
  const invalid = await fs.mkdtemp(path.join(os.tmpdir(), 'nila-capacity-invalid-'));
  await assert.rejects(createApp({ dataDir: invalid, ownerPassword: 'test-owner-password-123', customerBotCap: 5, capacityApprovedCap: 4 }), /CUSTOMER_BOT_CAP/);
  await fs.rm(invalid, { recursive: true, force: true });

  const { base, dataDir } = await fixture(t, { customerBotCap: 2 });
  const chats = await Promise.all([createChat(base), createChat(base), createChat(base)]);
  async function submit(chat) {
    const form = new FormData(); form.set('plan','telegram'); form.set('tier','free'); form.set('days','25'); form.set('wallet','DANA');
    return fetch(`${base}/api/conversations/${chat.id}/orders`, { method:'POST', headers:{Authorization:`Bearer ${chat.token}`}, body:form });
  }
  const responses = await Promise.all(chats.map(submit));
  assert.deepEqual(responses.map((response) => response.status).sort(), [201,201,202]);
  const bodies = await Promise.all(responses.map(json));
  const waitlist = bodies.find((body) => body.status === 'daftar_tunggu');
  assert.equal(waitlist.priceIDR, 0);
  const capacity = await json(await fetch(`${base}/api/capacity`));
  assert.deepEqual(capacity, { max:2, reserved:2, active:0, available:0, waitlist:1 });
  const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'store.json'), 'utf8'));
  assert.equal(saved.attachments.length, 0); assert.equal(saved.instances.length, 2);
  const cookie = await ownerLogin(base);
  const blocked = await fetch(`${base}/api/admin/orders/${bodies.find((body) => body.status === 'daftar_tunggu').id}`, { method:'PATCH', headers:{Cookie:cookie,'Content-Type':'application/json','X-Nila-Request':'owner'}, body:JSON.stringify({status:'menunggu_transfer'}) });
  assert.equal(blocked.status, 409);
  const releaseId = bodies.find((body) => body.status === 'menunggu_owner').id;
  const released = await fetch(`${base}/api/admin/orders/${releaseId}`, { method:'PATCH', headers:{Cookie:cookie,'Content-Type':'application/json','X-Nila-Request':'owner'}, body:JSON.stringify({status:'slot_dilepas',confirmRevoke:true}) });
  assert.equal(released.status, 200);
  const promoted = await fetch(`${base}/api/admin/orders/${waitlist.id}`, { method:'PATCH', headers:{Cookie:cookie,'Content-Type':'application/json','X-Nila-Request':'owner'}, body:JSON.stringify({status:'menunggu_transfer'}) });
  assert.equal(promoted.status, 200);
  assert.deepEqual(await json(await fetch(`${base}/api/capacity`)), { max:2, reserved:2, active:0, available:0, waitlist:0 });
  await assert.rejects(createApp({ dataDir, ownerPassword:'test-owner-password-123', customerBotCap:1, capacityApprovedCap:1 }), /Kapasitas 1 lebih kecil daripada 2 slot/);
  const legacyStore = JSON.parse(await fs.readFile(path.join(dataDir, 'store.json'), 'utf8')); delete legacyStore.instances;
  await fs.writeFile(path.join(dataDir, 'store.json'), JSON.stringify(legacyStore));
  await assert.rejects(createApp({ dataDir, ownerPassword:'test-owner-password-123', customerBotCap:1, capacityApprovedCap:1 }), /Kapasitas 1 lebih kecil daripada 2 slot/);
  await createApp({ dataDir, ownerPassword:'test-owner-password-123', customerBotCap:2, capacityApprovedCap:2 });
});

test('static site CORS is restricted to configured HTTPS origins', async (t) => {
  const origin='https://shop.example'; const {base}=await fixture(t,{webOrigins:origin});
  const health=await fetch(`${base}/api/health`,{headers:{Origin:origin}}); assert.equal(health.headers.get('access-control-allow-origin'),origin);
  const preflight=await fetch(`${base}/api/conversations`,{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,content-type'}});
  assert.equal(preflight.status,204); assert.match(preflight.headers.get('access-control-allow-headers'),/Authorization/i);
  const other=await fetch(`${base}/api/health`,{headers:{Origin:'https://evil.example'}}); assert.equal(other.headers.get('access-control-allow-origin'),null);
  const denied=await fetch(`${base}/api/conversations`,{method:'OPTIONS',headers:{Origin:'https://evil.example','Access-Control-Request-Method':'POST'}}); assert.equal(denied.status,403);
});
