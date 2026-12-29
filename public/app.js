const $ = (selector) => document.querySelector(selector);
const state = { chat: null, online: false, polling: null };
const statusText = { menunggu_transfer: 'Menunggu transfer', perlu_verifikasi: 'Menunggu verifikasi manual', disetujui_manual: 'Disetujui owner secara manual', ditolak: 'Ditolak', diproses_manual: 'Diproses manual', selesai_manual: 'Selesai manual' };
const price = { whatsapp: 6000, telegram: 5000 };

function money(value) { return new Intl.NumberFormat('id-ID').format(value); }
function esc(text) { return String(text ?? ''); }
function setOnline(online) {
  state.online = online;
  $('#server-dot').classList.toggle('is-online', online);
  $('#server-status').textContent = online ? 'Server terhubung · data disimpan di server ini' : 'Backend belum aktif · jalankan server Node untuk chat dan pesanan';
  $('#server-pill').textContent = online ? 'ONLINE' : 'OFFLINE';
  $('#chat-connection').textContent = online ? 'Inbox owner tersedia saat server aktif' : 'Server belum terhubung';
  $('#chat-text').disabled = !online;
  $('#chat-send').disabled = !online;
  $('#delete-chat').disabled = !online || !state.chat;
  $('#chat-hint').textContent = online ? 'Maksimal 1.200 karakter · jangan kirim data sensitif' : 'Server diperlukan untuk mengirim pesan.';
  if (!online) showEmpty('Backend belum aktif. Percakapan tidak dikirim atau disimpan di browser sebagai simulasi.');
}
function authHeaders(extra = {}) { return { ...extra, ...(state.chat ? { Authorization: `Bearer ${state.chat.token}` } : {}) }; }
async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...authHeaders(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Permintaan gagal (${response.status})`);
  return data;
}
function showEmpty(message) {
  const box = $('#chat-messages');
  box.replaceChildren();
  const empty = document.createElement('div'); empty.className = 'empty-chat';
  const line = document.createElement('span'); line.className = 'empty-line';
  const title = document.createElement('strong'); title.textContent = 'Mulai percakapan';
  const text = document.createElement('p'); text.textContent = message;
  empty.append(line, title, text); box.append(empty);
}
function renderMessages(messages) {
  const box = $('#chat-messages'); box.replaceChildren();
  if (!messages.length) { showEmpty('Kirim pertanyaan, atau buat permintaan pesanan di atas. Jangan kirim data sensitif.'); return; }
  for (const item of messages) {
    const bubble = document.createElement('div'); bubble.className = `message ${item.sender === 'customer' ? 'mine' : 'owner'}`;
    if (item.text) { const body = document.createElement('div'); body.textContent = item.text; bubble.append(body); }
    if (item.attachmentId) { const file = document.createElement('span'); file.className = 'attachment-note'; file.textContent = 'Lampiran gambar terkirim ke owner'; bubble.append(file); }
    const meta = document.createElement('span'); meta.className = 'message-meta'; meta.textContent = new Date(item.createdAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' }); bubble.append(meta); box.append(bubble);
  }
  box.scrollTop = box.scrollHeight;
}
async function ensureChat() {
  if (state.chat) return state.chat;
  const stored = localStorage.getItem('nila-store-chat');
  if (stored) { try { state.chat = JSON.parse(stored); } catch { localStorage.removeItem('nila-store-chat'); } }
  if (state.chat?.id && state.chat?.token) {
    try { await api(`/api/conversations/${encodeURIComponent(state.chat.id)}/messages`); return state.chat; }
    catch { localStorage.removeItem('nila-store-chat'); state.chat = null; }
  }
  const created = await api('/api/conversations', { method: 'POST', body: JSON.stringify({}) });
  state.chat = { id: created.id, token: created.token };
  localStorage.setItem('nila-store-chat', JSON.stringify(state.chat));
  return state.chat;
}
async function refreshChat() {
  if (!state.online || !state.chat) return;
  try {
    const data = await api(`/api/conversations/${encodeURIComponent(state.chat.id)}/messages`);
    renderMessages(data.messages);
    await refreshOrders();
  } catch (error) {
    if (error.message.toLowerCase().includes('percakapan') || error.message.includes('404')) {
      localStorage.removeItem('nila-store-chat'); state.chat = null; $('#delete-chat').disabled = true;
      showEmpty('Riwayat ini tidak tersedia. Muat ulang halaman untuk memulai chat baru.');
    }
  }
}
function renderOrders(items) {
  const panel = $('#my-orders'), list = $('#orders-list');
  if (!items.length) { panel.hidden = true; return; }
  panel.hidden = false; $('#orders-count').textContent = `${items.length} permintaan`;
  list.replaceChildren();
  for (const item of items) {
    const card = document.createElement('article'); card.className = 'order-item';
    const title = document.createElement('strong'); title.textContent = `${item.plan === 'whatsapp' ? 'WhatsApp' : 'Telegram'} · ${item.days} hari`;
    const meta = document.createElement('p'); meta.textContent = `${item.wallet} · ${item.priceIDR ? `Rp${money(item.priceIDR)} (draft)` : 'harga dikonfirmasi owner'}`;
    const status = document.createElement('span'); status.className = 'order-status'; status.textContent = statusText[item.status] || item.status;
    card.append(title, meta, status); list.append(card);
  }
}
async function refreshOrders() {
  if (!state.chat || !state.online) return;
  try { const data = await api(`/api/conversations/${encodeURIComponent(state.chat.id)}/orders`); renderOrders(data.orders); } catch {}
}
function updatePrice() {
  const plan = $('#plan').value, days = Number($('#days').value);
  $('#price-preview').replaceChildren();
  if (days === 25 && price[plan]) {
    $('#price-preview').append(document.createTextNode('Harga draft paket 25 hari: '));
    const strong = document.createElement('strong'); strong.textContent = `Rp${money(price[plan])}`; $('#price-preview').append(strong);
  } else $('#price-preview').textContent = 'Harga durasi ini belum dihitung. Owner akan konfirmasi sebelum transfer.';
}
function selectPlan(plan) { $('#plan').value = plan; updatePrice(); $('#pembayaran').scrollIntoView({ behavior: 'smooth' }); }

for (const button of document.querySelectorAll('.choose-service')) button.addEventListener('click', () => selectPlan(button.dataset.plan));
$('#plan').addEventListener('change', updatePrice); $('#days').addEventListener('input', updatePrice);
$('#proof').addEventListener('change', () => {
  const file = $('#proof').files[0];
  $('#file-hint').textContent = !file ? 'JPEG, PNG, atau WebP. File hanya terlihat oleh owner dan pemilik chat ini.' : file.size > 1024 * 1024 ? 'File terlalu besar. Batas maksimal 1 MB.' : `${file.name} · ${(file.size / 1024).toFixed(0)} KB`;
});
$('#chat-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const input = $('#chat-text'); const text = input.value.trim(); if (!text || !state.online) return;
  $('#chat-send').disabled = true;
  try { await ensureChat(); await api(`/api/conversations/${encodeURIComponent(state.chat.id)}/messages`, { method: 'POST', body: JSON.stringify({ text }) }); input.value = ''; await refreshChat(); }
  catch (error) { $('#chat-hint').textContent = error.message; }
  finally { $('#chat-send').disabled = !state.online; }
});
$('#order-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const feedback = $('#order-feedback'); feedback.classList.remove('is-error');
  const file = $('#proof').files[0];
  if (!state.online) { feedback.textContent = 'Server belum aktif. Jalankan aplikasi Node sebelum membuat pesanan.'; feedback.classList.add('is-error'); return; }
  if (!$('#consent').checked) return;
  if (file && file.size > 1024 * 1024) { feedback.textContent = 'File melebihi batas 1 MB.'; feedback.classList.add('is-error'); return; }
  const days = Number($('#days').value);
  if (!Number.isInteger(days) || days < 1 || days > 365) { feedback.textContent = 'Durasi harus 1 sampai 365 hari.'; feedback.classList.add('is-error'); return; }
  const submit = $('#order-submit'); submit.disabled = true; submit.textContent = 'Mengirim…';
  try {
    await ensureChat();
    const form = new FormData(); form.set('plan', $('#plan').value); form.set('days', String(days)); form.set('wallet', $('#wallet').value); if (file) form.set('proof', file);
    const result = await api(`/api/conversations/${encodeURIComponent(state.chat.id)}/orders`, { method: 'POST', body: form });
    feedback.textContent = `Permintaan ${result.id.slice(0, 8)} tersimpan. Tunggu owner membalas sebelum transfer.`;
    $('#proof').value = ''; $('#file-hint').textContent = 'JPEG, PNG, atau WebP. File hanya terlihat oleh owner dan pemilik chat ini.';
    await refreshChat();
  } catch (error) { feedback.textContent = error.message; feedback.classList.add('is-error'); }
  finally { submit.disabled = false; submit.textContent = 'Kirim permintaan'; }
});
$('#delete-chat').addEventListener('click', async () => {
  if (!state.chat || !confirm('Hapus riwayat chat, pesanan, dan lampiran yang terkait? Tindakan ini tidak bisa dibatalkan.')) return;
  try { await api(`/api/conversations/${encodeURIComponent(state.chat.id)}`, { method: 'DELETE' }); localStorage.removeItem('nila-store-chat'); state.chat = null; $('#my-orders').hidden = true; $('#delete-chat').disabled = true; showEmpty('Riwayat terhapus. Kirim pesan untuk memulai percakapan baru.'); }
  catch (error) { $('#chat-hint').textContent = error.message; }
});

(async function init() {
  updatePrice();
  try { await api('/api/health'); setOnline(true); await ensureChat(); $('#delete-chat').disabled = false; await refreshChat(); state.polling = setInterval(refreshChat, 5000); }
  catch { setOnline(false); }
})();
