import { getQueueStatus } from './resource-queue.js';

// Laporan antrean untuk perintah /antrean (Telegram) dan .antrean (WhatsApp).
// Hanya berisi label job, posisi, perkiraan ukuran, dan batas resource.
// Tidak ada token, nomor WA, chat id, atau isi environment yang ikut dikirim.

const mb = bytes => (Number(bytes || 0) / 1024 / 1024).toFixed(1);
const minutes = ms => Math.max(0, Math.round(Number(ms || 0) / 60000));

export function formatQueueStatus(status) {
  const limits = status?.limits || {};
  const active = status?.active;
  const waiting = Array.isArray(status?.waiting) ? status.waiting : [];
  const lines = [];

  lines.push(active
    ? `▶️ Sedang dikerjakan: ${String(active.label || 'media').slice(0, 40)} (${minutes(Date.now() - Number(active.since || Date.now()))} menit berjalan)`
    : '▶️ Tidak ada job yang sedang berjalan (antrean kosong).');

  if (waiting.length) {
    lines.push(`⏳ Mengantre (${waiting.length}):`);
    for (const row of waiting.slice(0, 10)) {
      lines.push(`  ${row.position}. ${String(row.label || 'job').slice(0, 40)}`
        + `${row.sizeBytes ? ` · ±${mb(row.sizeBytes)} MB` : ' · ukuran belum diketahui'}`
        + ` · menunggu ${minutes(row.waitedMs)} menit`
        + `${row.owner ? ' · owner' : ''}`);
    }
    if (waiting.length > 10) lines.push(`  ... ${waiting.length - 10} job lainnya tidak ditampilkan.`);
  } else {
    lines.push('⏳ Tidak ada job lain yang menunggu.');
  }

  lines.push(`🧾 Batas aktif${limits.channel ? ` (${limits.channel === 'whatsapp' ? 'WhatsApp' : 'Telegram'})` : ''}: ${limits.maxActiveJobs || 1} worker, maks ${limits.maxQueuedJobs ?? '-'} job mengantre, `
    + `MP3 maks ${limits.maxAudioMb ?? '-'} MB (${limits.maxAudioMinutes ?? '-'} menit), `
    + `MP4 maks ${limits.maxVideoMb ?? limits.maxDownloadMb ?? '-'} MB, `
    + `batas kirim ${limits.sendLimitMb ?? '-'} MB.`);
  lines.push(`💾 Ruang disk kosong: ${status?.freeDiskBytes == null ? 'tidak terbaca' : `${mb(status.freeDiskBytes)} MB`} · minimal aman ${mb(limits.minFreeDiskBytes)} MB.`);
  lines.push('Urutan: owner didahulukan, lalu ukuran terkecil, lalu FIFO untuk ukuran sama/tidak diketahui.');
  return lines.join('\n');
}

export async function queueStatusReport(options = {}) {
  return formatQueueStatus(await getQueueStatus(options));
}
