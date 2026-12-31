# Toko Digital Lina — Perubahan (branch main, baseline 120026e)

Status: commit LOKAL saja. Belum push, belum deploy, belum diuji di server Tokopetro.

## Sudah diubah + ada tesnya
1. Poller Telegram (owner & store) dipindah ke modul bersama `telegram/polling-loop.js`:
   getMe -> deleteWebhook -> getUpdates (timeout 25s), backoff + jitter, klasifikasi abort/409/429/401,
   degradasi short-poll setelah 3 gagal, token tidak pernah dicetak. `telegram/fetch-diagnostics.js`
   memberi detail aman (contoh: `dns ENOTFOUND; fetch failed queryA`) untuk `fetch failed`.
2. Registry status poller lintas proses `telegram/poller-registry.js` + perintah owner `/diagnosa-telegram`.
3. Script diagnostik `scripts/telegram-network-check.js` (`npm run telegram:check`): DNS, HTTPS tanpa token,
   getMe tanpa cetak token, long-poll vs short-poll, cek proxy.
4. Antrean resource `bot/src/resource-queue.js`: owner didahulukan real-time, lalu ukuran terkecil
   (bila metadata ada), FIFO untuk ukuran sama/tidak diketahui, anti-kelaparan 45s, tetap 1 worker aktif,
   tidak menolak job saat antrean masih ada ruang (cap default 6, env sampai 24), `getQueueStatus()` untuk `/antrean`.
5. Downloader `bot/src/local-downloader.js`: fallback format 4 tingkat (video) / 3 tingkat (audio) untuk
   error "Requested format is not available", preflight durasi MP3 (default 70 menit, env
   `MP3_MAX_DURATION_MIN`, job dibatalkan SEBELUM download + file sementara dibersihkan + notifikasi owner),
   target 200 MB (`DOWNLOAD_MAX_MB`), laporan batas kirim Telegram 50 MB, timeout configurable.
6. Alur kirim `bot/src/download-flow.js`: MP4 -> MP3 -> lirik berurutan, pesan kegagalan terpisah per langkah,
   sanitasi token/URL, ringkasan akhir yang tidak mengklaim berhasil. Dipakai `telegram/agent.js` (`/play`, `/mp3`, `/tt`).

## Belum dikerjakan (JUJUR)
- `/addsaldo`, lihat/set stok Telegram/WhatsApp, `/acc`, `/dld`, `/addwa`, redeem + tier membership
  (Noob/Human/Pro/Sakti), channel pengumuman, visual anime berizin.
- Uji download nyata di server (butuh yt-dlp + ffmpeg + jaringan server), tes `npm test` penuh setelah patch terakhir.
- `/antrean` sudah ada di sisi queue tetapi belum dipasang sebagai command di agent.

## Verifikasi tes terakhir
`node --test telegram/agent.test.js bot/src/download-flow.test.js bot/src/local-downloader.test.js bot/src/resource-queue.test.js`
=> 42 tests, 42 pass, 0 fail. Suite web penuh (96) lulus sebelum patch terakhir; jalankan ulang `npm test` sebelum deploy.

## Aman
- ZIP ini TIDAK memuat `linadigital.env`, file `.env` lain, token, pairing code, `node_modules`, `.git`, atau folder `data/`.
- Tidak ada file source yang dihapus; tidak ada `git reset/clean`; histori Git tidak ditulis ulang.
