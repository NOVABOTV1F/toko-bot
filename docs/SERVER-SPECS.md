# Spek server Toko Digital Lina + Telegram agent

## Trial / setup ringan yang sedang dipakai
- RAM 1 GB, CPU sekitar 100%, disk total 3 GB. Cocok hanya untuk tes ringan website dan bot, bukan jaminan olah media/download panjang. Pertahankan minimal 180 MB ruang kosong untuk menerima job media dan pantau pemakaian sebenarnya. Install ffmpeg dapat menghabiskan disk cukup besar; jangan jalankan `--system` pada container ini.
- Jalankan website + Telegram polling, uji menu/chat/AI; hindari olah/download banyak media.

## Minimum uji jalan lebih lega
- 2 vCPU, RAM 4 GB, SSD/NVMe 25 GB.
- Trafik keluar minimal 500 GB/bulan; koneksi stabil, port keluar HTTPS dan WhatsApp Web tidak diblokir.
- Node.js 22+, npm, ffmpeg, Python 3 dan yt-dlp.
- Cocok untuk website, WhatsApp Baileys, Telegram polling, chat AI, pencarian dan pemakaian media ringan. Jangan proses banyak video/foto bersamaan.

## Rekomendasi (dipakai harian + fitur media)
- 4 vCPU, RAM 8 GB, NVMe 40–60 GB.
- Transfer 1 TB/bulan atau lebih, uplink 1 Gbps bila tersedia.
- Volume persisten untuk seluruh folder `data/`, terutama store website, upload, cache media dan state Telegram. Backup terenkripsi di luar server.
- Batas kode media lokal sampai 80 MB di luar smoke-test; pada trial RAM 1 GB + disk 3 GB, gunakan hanya media kecil (maksimal konfigurasi uji 8 MB / 5 detik) dan satu job dalam satu waktu; Telegram Bot API memakai batas download proses 20 MB. Proses HD video/generate media dapat memakai CPU/RAM tinggi.

## Beban tinggi / banyak proses media
- 8 vCPU, RAM 16 GB, NVMe 80 GB atau lebih, transfer 2 TB/bulan+.
- Tambah worker/antrean media terpisah sebelum menambah jumlah proses bot. Hindari menjalankan dua proses memakai sesi WhatsApp yang sama.

## Runtime dan panel
- Pterodactyl/VM Linux yang menyimpan data secara persisten. Docker/egg harus menyediakan Node 22+; Python 3 + pip dibutuhkan hanya jika memasang yt-dlp lokal dengan `install-tools.sh --install`. ffmpeg harus disediakan egg/host (atau dipasang admin root) untuk MP3 dan gabung media.
- Startup command repo: `npm start`. Dengan `TELEGRAM_OWNER_BOT_TOKEN`, `OWNER_CHAT_ID`, dan `TELEGRAM_MODE=polling`, `npm start` ikut menjalankan Telegram. Website dan Telegram owner-agent memakai proses anak terpisah; tidak perlu owner/pairing number WhatsApp.
- Set `PORT` sesuai allocation panel dan publikasikan website melalui domain + HTTPS/reverse proxy. Polling Telegram tidak butuh domain; mode webhook butuh domain HTTPS dan secret.
- Vercel cocok untuk website statis/API webhook Telegram, tetapi tidak menjalankan Baileys secara persisten, tidak menjaga sesi/penyimpanan lokal, dan tidak menyediakan ffmpeg/yt-dlp secara otomatis. Untuk seluruh fitur dalam satu instalasi, gunakan host Node persisten.

## Environment yang perlu diisi sendiri
- Web/owner: `OWNER_PASSWORD`, `PORT`, `NODE_ENV`, `COOKIE_SECURE`.
- Telegram polling owner-only: `TELEGRAM_OWNER_BOT_TOKEN`, `OWNER_CHAT_ID` (diisi privat), `TELEGRAM_MODE=polling`.
- Bot toko pelanggan `@NILADIGITAL_bot`: `TELEGRAM_STORE_BOT_TOKEN` terpisah; menu order/saldo/deposit/transfer/redeem dan verifikasi manual tersedia, tetapi harga/stok/nomor tujuan kosong dan provisioning otomatis belum ada.
- AI: mulai dengan `AI_GEMINI_KEY_1` (v1-1), `AI_GROQ_KEY_1` (v2-1), `AI_OPENROUTER_KEY_1` (v3-1); slot 2–3 dapat ditambah privat.
- `SUPPORT_PHONE` diatur privat untuk kontak bantuan; tidak ada nomor WA owner/pairing di setup Telegram.
- Media: `NAZE_API_KEY` opsional; `FFMPEG_PATH` dan `YT_DLP_PATH` hanya bila binari tidak ada di PATH.
- Rahasia hanya di `linadigital.env` privat atau panel environment, jangan commit atau kirim lewat chat. Akun/key provider mematuhi limit masing-masing, tidak ada rotasi untuk melewati kuota.
