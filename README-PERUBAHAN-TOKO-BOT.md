# Toko Digital Lina — Perubahan & Panduan Update Server

Repo: https://github.com/NOVABOTV1F/toko-bot · branch `main` · baseline `120026e`

## 1. Yang sudah diubah (ada tesnya)
1. **Poller Telegram owner & toko** pindah ke modul bersama `telegram/polling-loop.js`:
   `getMe` → `deleteWebhook` → `getUpdates` timeout 25s, backoff + jitter, degradasi ke short-poll
   setelah 3 gagal, klasifikasi abort / 409 Conflict / 429 / 401, dan token tidak pernah ditulis ke log.
   Ini menyasar penyebab `fetch failed`.
2. **Diagnostik aman**: `telegram/fetch-diagnostics.js` (contoh keluaran `dns ENOTFOUND; fetch failed queryA`),
   registry status poller lintas proses `telegram/poller-registry.js`, command owner `/diagnosa-telegram`,
   dan script `npm run telegram:check` (`scripts/telegram-network-check.js`): DNS, HTTPS tanpa token,
   `getMe` (token hanya dilaporkan "terisi N char"), long-poll vs short-poll, cek proxy.
3. **Antrean resource** `bot/src/resource-queue.js`: owner didahulukan real-time, lalu ukuran terkecil
   (bila metadata tersedia), FIFO untuk ukuran sama/tidak diketahui, anti-kelaparan 45 detik, tetap 1 worker
   aktif untuk RAM 1 GB, job tidak ditolak selama antrean belum penuh (cap default 6, env
   `RESOURCE_MAX_QUEUED_JOBS` 1..24), plus `getQueueStatus()` untuk `/antrean`.
4. **Downloader** `bot/src/local-downloader.js`: fallback format 4 tingkat (video) / 3 tingkat (audio) untuk
   error `Requested format is not available`, preflight durasi MP3 (default 70 menit, env
   `MP3_MAX_DURATION_MIN`; job dibatalkan sebelum download, file sementara dibersihkan, owner dapat
   notifikasi privat), target ukuran 200 MB (env `DOWNLOAD_MAX_MB`), dan laporan batas kirim Telegram 50 MB.
5. **Alur kirim** `bot/src/download-flow.js`: MP4 → MP3 → lirik berurutan, pesan kegagalan terpisah per
   langkah (tidak ada klaim berhasil palsu), sanitasi token/URL, ringkasan akhir. Dipakai `/play`, `/mp3`, `/tt`.
6. **YouTube**: URL Community Post (`/post/...`) ditolak dengan pesan jelas karena bukan video langsung;
   Shorts diizinkan bila stream tersedia.

## 2. Hasil tes (bukti nyata)
- Perintah: `npm test` (suite root/web `node --test` + workspace `bot`).
- Hasil pada commit ini: **web 96 pass / 0 fail**, **bot 86 pass / 0 fail** → **182 tes, 0 gagal**.
- TIDAK termasuk: unduhan nyata dari YouTube/TikTok (butuh yt-dlp + ffmpeg + jaringan server), dan tes live
  Telegram di server. Keduanya belum dibuktikan.

## 3. BELUM dikerjakan (jangan dianggap sudah ada)
- `/addsaldo`, lihat/set stok Telegram/WhatsApp, `/acc`, `/dld`, `/addwa`.
- Redeem + tier membership Noob/Human/Pro/Sakti (Rp500/5%, Rp1.000/8%, Rp2.000/16%, Rp5.000/28%, masa aktif 30 hari).
- Channel pengumuman, visual anime berizin, command `/antrean` di agent (modulnya sudah ada, command belum dipasang).
- Integrasi jalur WhatsApp (`bot/src/handlers.js`) ke `download-flow.js`.
- Batas kirim riil file besar belum diuji (Telegram bot API praktis 50 MB, target unduh 200 MB).

## 4. Panduan update di server Tokopetro (jalankan sendiri dari panel)
```bash
cd ~/toko-bot
git status --short
# kalau ada perubahan lokal: JANGAN git reset / git clean / checkout --.
# laporkan dulu isinya, baru putuskan (stash atau commit).

git pull --ff-only origin main
git rev-parse --short HEAD        # harus 7b8682e (atau SHA yang tertulis di GitHub)

# dependencies tidak berubah di commit ini -> npm install / npm ci TIDAK perlu.
# jalankan hanya kalau muncul pesan dependency:
#   npm install
npm test

# restart dari panel (bukan kill manual sebagian), lalu pantau log:
#   harus tampil: telegram owner poller start + telegram-store poller start tanpa "fetch failed" berulang
```
Setelah hidup, dari chat owner:
1. kirim `/diagnosa-telegram` → baca hasil (aman, tanpa token);
2. tes 1 video publik pendek dengan `/play <url>` → harus datang MP4, lalu MP3, lalu lirik (bila ada);
3. cek `.ytmch` (pengganti `.ytscan`) dan `.queue`.

## 5. Aturan aman
- Jangan pernah `cat linadigital.env` di chat/log. Gunakan panel editor rahasia.
- Jangan `git reset --hard`, `git clean`, atau rewrite history.
- Jangan hapus folder `data/`: sesi WhatsApp (pairing) dan state toko ada di sana. Pairing code/QR hanya
  diminta ulang kalau `data/auth` benar-benar hilang.
- Semua token hanya dibaca dari `linadigital.env`; log sudah disamarkan.
- Perintah pembersih storage hanya menghapus media/temporer hasil unduhan, bukan source/config.
