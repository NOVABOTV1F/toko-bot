const $ = (selector) => document.querySelector(selector);
const state = { loggedIn: false, selected: '', timer: null, statuses: {} };
const csrf = { 'X-Nila-Request': 'owner' };
const statusLabels = { menunggu_owner: 'Menunggu persetujuan owner (gratis)', menunggu_transfer: 'Menunggu transfer', perlu_verifikasi: 'Menunggu verifikasi manual', disetujui_manual: 'Disetujui owner secara manual', ditolak: 'Ditolak', diproses_manual: 'Diproses manual', selesai_manual: 'Selesai manual', aktif_manual: 'Bot aktif manual (status owner)', ditangguhkan_manual: 'Akses ditangguhkan (slot tetap terpakai)', akses_dicabut: 'Akses dicabut manual (slot dilepas)', daftar_tunggu: 'Daftar tunggu (belum ada slot)', slot_dilepas: 'Slot dilepas (bot nonaktif/kedaluwarsa)' };

async function api(url, options = {}) {
  const isForm = options.body instanceof FormData;
  const response = await fetch(url, { credentials: 'same-origin', ...options, headers: { ...(!isForm && options.method !== 'GET' ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Permintaan gagal (${response.status})`);
  return data;
}
function showFeedback(node, text, error = false) { node.textContent = text; node.classList.toggle('is-error', error); }
function time(value) { return new Date(value).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' }); }
function clear(node) { node.replaceChildren(); }
function messageBubble(message) {
  const bubble = document.createElement('div'); bubble.className = `message ${message.sender === 'owner' ? 'mine' : 'owner'}`;
  if (message.text) { const body = document.createElement('div'); body.textContent = message.text; bubble.append(body); }
  if (message.attachmentId) {
    const image = document.createElement('img'); image.src = `/api/files/${encodeURIComponent(message.attachmentId)}`; image.alt = 'Lampiran gambar dari percakapan'; image.loading = 'lazy'; bubble.append(image);
  }
  const meta = document.createElement('span'); meta.className = 'message-meta'; meta.textContent = `${message.sender === 'owner' ? 'Owner' : 'Pelanggan'} · ${time(message.createdAt)}`; bubble.append(meta); return bubble;
}
async function loadConversations() {
  const { conversations } = await api('/api/admin/conversations'); const list = $('#conversation-list'); clear(list);
  if (!conversations.length) { list.innerHTML = '<p class="empty-state">Belum ada pesan.</p>'; return; }
  for (const conversation of conversations) {
    const button = document.createElement('button'); button.type = 'button'; button.className = `conversation-row${state.selected === conversation.id ? ' selected' : ''}`;
    const title = document.createElement('strong');
    const id = document.createElement('span'); id.textContent = `Chat ${conversation.id.slice(0, 8)}`;
    const date = document.createElement('span'); date.textContent = time(conversation.updatedAt);
    title.append(id, date);
    const preview = document.createElement('p'); preview.textContent = conversation.preview || 'Percakapan baru';
    button.append(title, preview); button.addEventListener('click', () => selectConversation(conversation.id)); list.append(button);
  }
}
async function selectConversation(id) {
  state.selected = id; $('#conversation-title').textContent = `Chat ${id.slice(0, 8)}`; $('#reply-text').disabled = false; $('#reply-button').disabled = false;
  await loadConversations(); await loadMessages();
}
async function loadMessages() {
  if (!state.selected) return;
  const data = await api(`/api/admin/conversations/${encodeURIComponent(state.selected)}/messages`);
  const panel = $('#owner-messages'); clear(panel);
  if (!data.messages.length) { const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'Belum ada pesan di chat ini.'; panel.append(empty); }
  else for (const message of data.messages) panel.append(messageBubble(message));
  panel.scrollTop = panel.scrollHeight; $('#conversation-status').textContent = data.status === 'open' ? 'Terbuka' : data.status;
}
function renderOrders(orders) {
  const box = $('#owner-orders'); clear(box);
  if (!orders.length) { const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'Belum ada permintaan pesanan.'; box.append(empty); return; }
  for (const order of orders) {
    const card = document.createElement('article'); card.className = 'owner-order';
    const head = document.createElement('div'); head.className = 'owner-order-head'; const title = document.createElement('h3'); title.textContent = `${order.plan === 'whatsapp' ? 'WhatsApp' : 'Telegram'} · ${(order.tier || 'free').toUpperCase()} · ${order.days} hari`;
    const short = document.createElement('span'); short.className = 'owner-muted'; short.textContent = order.id.slice(0, 8); head.append(title, short);
    const meta = document.createElement('p'); meta.textContent = `${order.status === 'daftar_tunggu' ? 'Belum ada slot; jangan terima pembayaran' : `${order.wallet} · ${order.priceIDR != null ? `Rp${new Intl.NumberFormat('id-ID').format(order.priceIDR)} (total draft)` : 'harga perlu dikonfirmasi'}`} · ${time(order.createdAt)}`;
    const status = document.createElement('select'); status.setAttribute('aria-label', `Status pesanan ${order.id.slice(0, 8)}`);
    for (const [value, label] of Object.entries(state.statuses)) { const option = document.createElement('option'); option.value = value; option.textContent = label; option.selected = value === order.status; status.append(option); }
    status.addEventListener('change', async () => {
      const nextStatus = status.value;
      const confirmRevoke = ['akses_dicabut', 'slot_dilepas'].includes(nextStatus) || (nextStatus === 'ditolak' && ['disetujui_manual', 'diproses_manual', 'selesai_manual', 'aktif_manual', 'ditangguhkan_manual'].includes(order.status));
      if (confirmRevoke && !window.confirm(`Konfirmasi cabut akses/slot untuk pesanan ${order.id.slice(0, 8)}? Catatan lokal ini tidak otomatis mematikan worker bot.`)) { status.value = order.status; return; }
      status.disabled = true;
      try { await api(`/api/admin/orders/${encodeURIComponent(order.id)}`, { method: 'PATCH', headers: csrf, body: JSON.stringify({ status: nextStatus, ...(confirmRevoke ? { confirmRevoke: true } : {}) }) }); await loadOrders(); await loadConversations(); if (state.selected === order.conversationId) await loadMessages(); }
      catch (error) { toast(error.message, true); status.value = order.status; }
      finally { status.disabled = false; }
    });
    card.append(head, meta);
    if (order.proofAttachmentId) { const image = document.createElement('img'); image.src = `/api/files/${encodeURIComponent(order.proofAttachmentId)}`; image.alt = 'Bukti transfer yang diunggah pelanggan'; image.loading = 'lazy'; card.append(image); }
    else { const note = document.createElement('p'); note.textContent = order.status === 'daftar_tunggu' ? 'Bukti tidak disimpan untuk daftar tunggu; jangan minta pembayaran.' : 'Belum ada bukti gambar.'; card.append(note); }
    card.append(status); box.append(card);
  }
}
function renderCustomers(customers) {
  const box = $('#verified-customers'); clear(box);
  if (!customers.length) { const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'Belum ada pelanggan berstatus disetujui/diproses/aktif. Permintaan yang belum diverifikasi tidak ditampilkan sebagai pelanggan.'; box.append(empty); return; }
  for (const customer of customers) {
    const card = document.createElement('article'); card.className = 'owner-order';
    const title = document.createElement('h3'); title.textContent = `${customer.plan === 'whatsapp' ? 'WhatsApp' : 'Telegram'} · ${(customer.tier || 'free').toUpperCase()} · ${customer.days} hari`;
    const meta = document.createElement('p'); meta.textContent = `${statusLabels[customer.status] || customer.status} · Chat ${customer.conversationId.slice(0, 8)} · Order ${customer.orderId.slice(0, 8)}`;
    const times = document.createElement('p'); times.className = 'owner-muted'; times.textContent = `Terverifikasi: ${time(customer.verifiedAt)}${customer.assignedAt ? ` · Status aktif dicatat: ${time(customer.assignedAt)}` : ' · Belum dicatat aktif'}`;
    card.append(title, meta, times); box.append(card);
  }
}
function renderAudit(entries) {
  const box = $('#owner-audit'); clear(box);
  if (!entries.length) { const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'Belum ada perubahan status yang dicatat.'; box.append(empty); return; }
  for (const entry of entries) {
    const row = document.createElement('p'); row.className = 'audit-entry';
    row.textContent = `${time(entry.createdAt)} · ${entry.action} · order ${entry.orderId.slice(0, 8)} · ${statusLabels[entry.previousStatus] || entry.previousStatus} → ${statusLabels[entry.status] || entry.status}`; box.append(row);
  }
}
async function loadOrders() { const data = await api('/api/admin/orders'); state.statuses = data.statuses; const cap = data.capacity; $('#capacity-summary').textContent = `Slot dipesan/aktif: ${cap.reserved}/${cap.max} · tersedia: ${cap.available} · antrean: ${cap.waitlist}. Batas keras 4; peningkatan di atas 2 perlu verifikasi resource dan kesehatan server.`; renderOrders(data.orders); renderCustomers(data.customers || []); renderAudit(data.audit || []); }
async function refresh() { if (!state.loggedIn) return; try { await Promise.all([loadConversations(), loadOrders()]); if (state.selected) await loadMessages(); } catch (error) { if (error.message.includes('Login owner')) logout(); } }
function toast(text, error = false) { const node = document.createElement('div'); node.className = `toast${error ? ' error' : ''}`; node.textContent = text; document.body.append(node); setTimeout(() => node.remove(), 3000); }
function logout() { state.loggedIn = false; if (state.timer) clearInterval(state.timer); $('#owner-app').hidden = true; $('#login-card').hidden = false; $('#owner-password').value = ''; }
async function showApp() { await api('/api/admin/me'); state.loggedIn = true; $('#login-card').hidden = true; $('#owner-app').hidden = false; await refresh(); state.timer = setInterval(refresh, 7000); }

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const feedback = $('#login-feedback'); showFeedback(feedback, 'Memeriksa…');
  try { await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('#owner-password').value }) }); await showApp(); }
  catch (error) { showFeedback(feedback, error.message, true); }
});
$('#logout-button').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST', headers: csrf, body: JSON.stringify({}) }); } catch {} logout(); });
$('#refresh-button').addEventListener('click', () => refresh().catch((error) => toast(error.message, true)));
$('#reply-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const text = $('#reply-text').value.trim(); if (!text || !state.selected) return;
  $('#reply-button').disabled = true;
  try { await api(`/api/admin/conversations/${encodeURIComponent(state.selected)}/messages`, { method: 'POST', headers: csrf, body: JSON.stringify({ text }) }); $('#reply-text').value = ''; await loadMessages(); await loadConversations(); }
  catch (error) { toast(error.message, true); }
  finally { $('#reply-button').disabled = false; }
});
$('#pairing-button').addEventListener('click', async () => {
  const button = $('#pairing-button'), output = $('#pairing-output'); button.disabled = true; output.hidden = true;
  try { const data = await api('/api/admin/pairing-code', { method: 'GET', headers: csrf }); output.textContent = data.code; output.hidden = false; $('#pairing-help').textContent = `Berlaku sampai ${new Date(data.expiresAt).toLocaleTimeString('id-ID')}. Gunakan di WhatsApp > Perangkat tertaut > Tautkan dengan nomor telepon.`; button.textContent = 'Kode sudah ditampilkan'; }
  catch (error) { toast(error.message, true); button.disabled = false; }
});
(async () => { try { await showApp(); } catch { $('#login-card').hidden = false; } })();
