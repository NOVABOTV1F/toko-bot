# Spek server Nila Store + bot

## Trial / setup ringan
- 1 vCPU (100%), RAM 2 GB, ruang kosong 1 GB+ (disk 3 GB cukup untuk tes kode dan dependencies bila tidak menyimpan banyak media).
- Jalankan website + WhatsApp + Telegram polling, uji menu/chat/AI; hindari olah/download banyak media.

## Minimum uji jalan lebih lega
- 2 vCPU, RAM 4 GB, SSD/NVMe 25 GB.
- Trafik keluar minimal 500 GB/bulan; koneksi stabil, port keluar HTTPS dan WhatsApp Web tidak diblokir.
- Node.js 22+, npm, ffmpeg, Python 3 dan yt-dlp.
- Cocok untuk website, WhatsApp Baileys, Telegram polling, chat AI, pencarian dan pemakaian media ringan. Jangan proses banyak video/foto bersamaan.

## Rekomendasi (dipakai harian + fitur media)
- 4 vCPU, RAM 8 GB, NVMe 40–60 GB.
- Transfer 1 TB/bulan atau lebih, uplink 1 Gbps bila tersedia.
- Volume persisten untuk seluruh folder `data/`, terutama sesi WhatsApp, store website, upload, cache media dan state Telegram. Backup terenkripsi di luar server.
- Batas kode media saat ini sampai 80 MB di WhatsApp/local downloader; pada trial RAM 2 GB, gunakan media kecil (disarankan <20 MB) dan satu unduhan/proses dalam satu waktu; Telegram Bot API memakai batas download proses 20 MB. Proses HD video/generate media dapat memakai CPU/RAM tinggi.

## Beban tinggi / banyak proses media
- 8 vCPU, RAM 16 GB, NVMe 80 GB atau lebih, transfer 2 TB/bulan+.
- Tambah worker/antrean media terpisah sebelum menambah jumlah proses bot. Hindari menjalankan dua proses memakai sesi WhatsApp yang sama.

## Runtime dan panel
- Pterodactyl/VM Linux yang menyimpan data secara persisten. Docker/egg harus menyediakan Node 22, ffmpeg, Python 3, dan yt-dlp untuk unduh/olah media.
- Startup command repo: `npm start`. Dengan `TELEGRAM_BOT_TOKEN`, `OWNER_CHAT_ID`, dan `TELEGRAM_MODE=polling`, `npm start` ikut menjalankan Telegram. Website, WA, Telegram memakai proses anak terpisah.
- Set `PORT` sesuai allocation panel dan publikasikan website melalui domain + HTTPS/reverse proxy. Polling Telegram tidak butuh domain; mode webhook butuh domain HTTPS dan secret.
- Vercel cocok untuk website statis/API webhook Telegram, tetapi tidak menjalankan Baileys secara persisten, tidak menjaga sesi/penyimpanan lokal, dan tidak menyediakan ffmpeg/yt-dlp secara otomatis. Untuk seluruh fitur dalam satu instalasi, gunakan host Node persisten.

## Environment yang perlu diisi sendiri
- Web/owner: `OWNER_PASSWORD`, `PORT`, `NODE_ENV`, `COOKIE_SECURE`.
- WhatsApp: `OWNER_NUMBER`, `PAIRING_NUMBER`, `BOT_PREFIX`.
- Telegram polling: `TELEGRAM_BOT_TOKEN`, `OWNER_CHAT_ID`, `TELEGRAM_MODE=polling`.
- AI umum: satu atau lebih dari `AI_GEMINI_KEY_1..5`, `AI_GROQ_KEY_1..5`, `AI_OPENROUTER_KEY_1..5`; `DEFAULT_AI_PROVIDER=auto`.
- Khusus DKEY untuk `.aim`/`.aic`: `DKEY_API_KEY`, opsional `DKEY_BASE_URL`.
- Media: `NAZE_API_KEY` opsional; `FFMPEG_PATH` dan `YT_DLP_PATH` hanya bila binari tidak ada di PATH.
- Rahasia hanya di `.env` privat atau panel environment, jangan commit atau kirim lewat chat. Akun/key provider mematuhi limit masing-masing, tidak ada rotasi untuk melewati kuota.
