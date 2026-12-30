const $ = (selector) => document.querySelector(selector);
const API_BASE = String(window.TOKO_CONFIG?.apiBase || '').replace(/\/+$/, '');
const CHAT_STORAGE_KEY = 'toko-digital-lina-chat';
const state = { chat: null, online: false, polling: null };
const statusText = { menunggu_owner: 'Menunggu persetujuan owner (gratis)', menunggu_transfer: 'Menunggu transfer', perlu_verifikasi: 'Menunggu verifikasi manual', disetujui_manual: 'Disetujui owner secara manual', ditolak: 'Ditolak', diproses_manual: 'Diproses manual', selesai_manual: 'Selesai manual', aktif_manual: 'Bot aktif manual (slot dipakai)', daftar_tunggu: 'Daftar tunggu (belum ada slot)', slot_dilepas: 'Slot dilepas (bot nonaktif/kedaluwarsa)' };
const basePrice = { whatsapp: 6000, telegram: 5000 };
const tierAddon = { free: 0, standard: 3000, pro: 6000, ultra: 8000 };
const tierName = { free: 'Free', standard: 'Standard', pro: 'Pro', ultra: 'Ultra' };
const tierQuota = { free: '20 unduhan', standard: '60 unduhan', pro: '120 unduhan', ultra: 'kuota internal tanpa batas' };
const serviceFee = 129;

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
  const response = await fetch(`${API_BASE}${url}`, { ...options, headers: { ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...authHeaders(options.headers || {}) } });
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
  const stored = localStorage.getItem(CHAT_STORAGE_KEY) || localStorage.getItem('nila-store-chat');
  if (stored) { try { state.chat = JSON.parse(stored); } catch { localStorage.removeItem(CHAT_STORAGE_KEY); localStorage.removeItem('nila-store-chat'); } }
  if (state.chat?.id && state.chat?.token) {
    try { await api(`/api/conversations/${encodeURIComponent(state.chat.id)}/messages`); return state.chat; }
    catch { localStorage.removeItem(CHAT_STORAGE_KEY); localStorage.removeItem('nila-store-chat'); state.chat = null; }
  }
  const created = await api('/api/conversations', { method: 'POST', body: JSON.stringify({}) });
  state.chat = { id: created.id, token: created.token };
  localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(state.chat));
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
      localStorage.removeItem(CHAT_STORAGE_KEY); localStorage.removeItem('nila-store-chat'); state.chat = null; $('#delete-chat').disabled = true;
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
    const title = document.createElement('strong'); title.textContent = `${item.plan === 'whatsapp' ? 'WhatsApp' : 'Telegram'} · ${tierName[item.tier] || 'Paket'} · ${item.days} hari`;
    const meta = document.createElement('p'); meta.textContent = item.status === 'daftar_tunggu' ? 'Belum ada slot. Belum ada biaya, jangan transfer.' : item.tier==='free' ? 'Gratis · Rp0 · tidak perlu transfer' : `${item.wallet} · ${item.priceIDR != null ? `Rp${money(item.priceIDR)} (nominal draft)` : 'harga dikonfirmasi owner'}`;
    const status = document.createElement('span'); status.className = 'order-status'; status.textContent = statusText[item.status] || item.status;
    card.append(title, meta, status); list.append(card);
  }
}
async function refreshOrders() {
  if (!state.chat || !state.online) return;
  try { const data = await api(`/api/conversations/${encodeURIComponent(state.chat.id)}/orders`); renderOrders(data.orders); } catch {}
}
async function refreshCapacity() {
  const node = $('#capacity-status'); if (!node || !state.online) return;
  try { const capacity = await api('/api/capacity'); node.textContent = capacity.available > 0 ? `Slot bot tersedia: ${capacity.available} dari ${capacity.max}. Pesanan tetap menunggu pengecekan owner.` : `Slot bot penuh (${capacity.reserved}/${capacity.max}). Permintaan baru masuk daftar tunggu, belum ada biaya dan jangan transfer.`; }
  catch { node.textContent = 'Status kapasitas belum bisa dimuat.'; }
}
function updatePrice() {
  const plan = $('#plan').value, tier = $('#tier').value, days = Number($('#days').value);
  const preview = $('#price-preview'); preview.replaceChildren();
  const quota = document.createElement('span'); quota.textContent = `${tierQuota[tier] || 'kuota sesuai paket'}${tier==='free'?'':' · add-on '+(tierName[tier]||'paket')+' Rp'+money(tierAddon[tier]||0)}`;
  preview.append(quota, document.createElement('br'));
  const isFree=tier==='free';
  $('#wallet-control').hidden=isFree; $('#wallet').disabled=isFree; $('#wallet').required=!isFree;
  $('#qr-payment').hidden=isFree; $('#proof-control').hidden=isFree; $('#proof').disabled=isFree;
  $('#consent-copy').textContent=isFree?'Saya paham permintaan paket gratis akan disimpan di server owner dan tetap perlu persetujuan owner.':'Saya paham permintaan dan bukti opsional akan disimpan di server owner untuk pemeriksaan manual.';
  if(isFree){const strong=document.createElement('strong');strong.textContent='Gratis · Total Rp0. Tidak ada biaya dan tidak perlu transfer.';preview.append(strong,document.createTextNode(' Owner tetap memeriksa ketersediaan paket.'));}
  else if (days === 25) {
    const total = basePrice[plan] + tierAddon[tier] + serviceFee;
    preview.append(document.createTextNode(`Harga dasar bot + add-on paket + biaya layanan Rp${money(serviceFee)} = total draft ${plan === 'whatsapp' ? 'WhatsApp' : 'Telegram'}: `));
    const strong = document.createElement('strong'); strong.textContent = `Rp${money(total)}`; preview.append(strong);
  } else preview.append(document.createTextNode('Harga masa aktif selain 25 hari menunggu konfirmasi owner, belum bisa dihitung otomatis.'));
}
function selectPlan(plan) { $('#plan').value = plan; updatePrice(); $('#pembayaran').scrollIntoView({ behavior: 'smooth' }); }

for (const button of document.querySelectorAll('.choose-service')) button.addEventListener('click', () => selectPlan(button.dataset.plan));
$('#plan').addEventListener('change', updatePrice); $('#tier').addEventListener('change', updatePrice); $('#days').addEventListener('input', updatePrice);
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
    const form = new FormData(); form.set('plan', $('#plan').value); form.set('tier', $('#tier').value); form.set('days', String(days)); form.set('wallet', $('#tier').value==='free'?'Gratis':$('#wallet').value); if (file && $('#tier').value!=='free') form.set('proof', file);
    const result = await api(`/api/conversations/${encodeURIComponent(state.chat.id)}/orders`, { method: 'POST', body: form });
    feedback.textContent = result.status === 'daftar_tunggu' ? `Slot penuh. Permintaan ${result.id.slice(0, 8)} masuk daftar tunggu. Belum ada biaya, jangan transfer; bukti tidak disimpan.` : result.tier==='free' ? `Permintaan gratis ${result.id.slice(0,8)} tersimpan dengan total Rp0. Tidak perlu transfer; tunggu persetujuan owner.` : `Permintaan ${result.id.slice(0, 8)} tersimpan. Tunggu owner membalas sebelum transfer.`;
    $('#proof').value = ''; updatePrice(); $('#file-hint').textContent = 'JPEG, PNG, atau WebP. File hanya terlihat oleh owner dan pemilik chat ini.';
    await Promise.all([refreshChat(), refreshCapacity()]);
  } catch (error) { feedback.textContent = error.message; feedback.classList.add('is-error'); }
  finally { submit.disabled = false; submit.textContent = 'Kirim permintaan'; }
});
$('#delete-chat').addEventListener('click', async () => {
  if (!state.chat || !confirm('Hapus riwayat chat, pesanan, dan lampiran yang terkait? Tindakan ini tidak bisa dibatalkan.')) return;
  try { await api(`/api/conversations/${encodeURIComponent(state.chat.id)}`, { method: 'DELETE' }); localStorage.removeItem(CHAT_STORAGE_KEY); localStorage.removeItem('nila-store-chat'); state.chat = null; $('#my-orders').hidden = true; $('#delete-chat').disabled = true; showEmpty('Riwayat terhapus. Kirim pesan untuk memulai percakapan baru.'); }
  catch (error) { $('#chat-hint').textContent = error.message; }
});

function startParticles() {
  const canvas = $('#particles'); if (!canvas || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const context = canvas.getContext('2d'); if (!context) return;
  let width = 0, height = 0, frame = 0, lastDraw = 0, particles = [];
  const resize = () => {
    const scale = Math.min(window.devicePixelRatio || 1, 1.5);
    width = Math.max(1, window.innerWidth); height = Math.max(1, window.innerHeight);
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    const count = Math.min(44, Math.max(18, Math.round(width * height / 34000)));
    particles = Array.from({ length: count }, () => ({ x: Math.random()*width, y: Math.random()*height, r: .55+Math.random()*.75, vx: (Math.random()-.5)*.12, vy: (Math.random()-.5)*.12 }));
  };
  const draw = (time) => {
    frame = requestAnimationFrame(draw);
    if (document.hidden || time-lastDraw < 33) return;
    lastDraw = time; context.clearRect(0,0,width,height); context.fillStyle = '#111';
    for (const dot of particles) { dot.x += dot.vx; dot.y += dot.vy; if(dot.x<0||dot.x>width)dot.vx*=-1; if(dot.y<0||dot.y>height)dot.vy*=-1; context.beginPath(); context.arc(dot.x,dot.y,dot.r,0,Math.PI*2); context.fill(); }
  };
  resize(); window.addEventListener('resize', resize, { passive:true }); frame = requestAnimationFrame(draw);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !frame) frame = requestAnimationFrame(draw); });
}

(async function init() {
  const ownerLink = document.querySelector('.owner-link'); if (ownerLink && API_BASE) ownerLink.href = `${API_BASE}/owner`;
  const qr = $('#payment-qr'), qrHint = $('#qr-placeholder');
  if (qr) { qr.addEventListener('load', () => { if (qr.naturalWidth > 0) { qr.hidden = false; qrHint.hidden = true; } }); qr.addEventListener('error', () => { qr.hidden = true; qrHint.hidden = false; }); }
  startParticles();
  updatePrice();
  try { await api('/api/health'); setOnline(true); await Promise.all([ensureChat(), refreshCapacity()]); $('#delete-chat').disabled = false; await refreshChat(); state.polling = setInterval(() => { refreshChat(); refreshCapacity(); }, 5000); }
  catch { setOnline(false); }
})();
