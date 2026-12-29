# Pasang Nila Store + WhatsApp + Telegram di Pterodactyl

Semua source ada di satu repo. Gunakan Node.js 22+, storage persisten, dan jangan jalankan dua salinan dengan sesi WhatsApp yang sama.

## 1. Unggah source

1. Dari repo GitHub `NOVABOTV1F/toko-bot`, unduh source melalui **Code → Download ZIP** (atau clone repo dari panel bila tersedia).
2. ZIP GitHub membungkus file di folder `toko-bot-main/`. Upload isi folder itu ke root server, atau jika dibiarkan sebagai subfolder, awali perintah install/start dengan `cd toko-bot-main &&`. Pastikan `package.json`, `package-lock.json`, `server.js`, folder `bot/`, dan folder `telegram/` berada di working directory yang dipakai startup.
3. Pilih egg/image Node.js 22+. Untuk downloader lokal, image harus menyediakan Python 3, `yt-dlp`, dan `ffmpeg` juga. Tanpa itu, fungsi media lokal akan menolak proses dengan pesan dependency belum tersedia.

## 2. Startup dan dependency

Atur working directory ke folder root repo dan startup command `npm start`. Di console server jalankan sekali:

```sh
node -v
npm ci --omit=dev --no-audit --no-fund
npm test
```

Pastikan Node menampilkan versi 22 atau lebih baru dan tes lulus. Lalu Start server. Jangan menghapus folder `data/`: di situ sesi WhatsApp, state Telegram, data website, dan file kerja disimpan.

## 3. Environment variables privat

Gunakan nama yang ada di [`.env.example`](../.env.example), masukkan nilainya di Startup / Environment Variables pada panel. Jangan unggah `.env`, jangan commit rahasia, dan jangan kirim token atau API key lewat chat.

Untuk memulai, isi:

- `PORT`: port allocation dari panel.
- `NODE_ENV=production`.
- `OWNER_PASSWORD`: password unik yang kuat untuk halaman owner website.
- `OWNER_NUMBER` dan `PAIRING_NUMBER`: nomor WhatsApp owner, digit internasional tanpa `+`.
- `BOT_NAME=Nila Store` dan `BOT_PREFIX=.`.
- `TELEGRAM_MODE=polling`, `TELEGRAM_BOT_TOKEN`, `OWNER_CHAT_ID`: token Telegram dan angka chat ID pribadi owner.
- Opsional AI: `AI_GEMINI_BASE_URL=https://generativelanguage.googleapis.com/v1beta` dan key di `AI_GEMINI_KEY_1` sampai `_5`. Default base URL cukup untuk Gemini resmi. Isi hanya slot yang dipakai. Groq/OpenRouter juga punya slot `_1` sampai `_5`.
- Opsional downloader eksternal: `NAZE_API_KEY`. Kosongkan bila tidak ada.

`npm start` menjalankan website, WhatsApp, dan bila Telegram variables tersedia, Telegram polling. Polling tidak memerlukan domain. Website pelanggan perlu domain + HTTPS/reverse proxy; `PORT` harus cocok dengan allocation panel.

## 4. Hubungkan WhatsApp dan tes Telegram

1. Buka `http(s)://domain/owner`, login dengan `OWNER_PASSWORD`, lalu tekan **Tampilkan kode pairing** dan tautkan akun WhatsApp owner di aplikasi resminya. Jangan unggah atau bagikan kode pairing/sesi.
2. Kirim `.ping`, `.menu`, lalu `.ai tes` dari chat pribadi yang diizinkan. Untuk Telegram, chat bot dari akun owner; akses selain `OWNER_CHAT_ID` ditolak.
3. Jika fitur AI belum aktif, setidaknya satu key provider yang valid harus ada. Key tidak pernah terlihat penuh di menu.

## 5. Mengganti key nanti

Edit nilai `AI_GEMINI_KEY_1` (atau slot lain) di Startup / Environment Variables panel, simpan, lalu restart server. Key baru menggantikan nilai slot tersebut. Pilih slot aktif tanpa mengubah secret: WhatsApp `.usekey-1-2`, Telegram `/usekey-1-2` (`1=Gemini`, `2=Groq`, `3=OpenRouter`; angka terakhir slot 1–5). `.list key` atau `/keys` hanya menampilkan status/key tersamarkan. Jangan tempelkan nilai key di chat, GitHub Issues, README, atau screenshot. Untuk perubahan source, commit ke GitHub lalu unggah source baru; jangan mengganti folder `data/`.

## 6. Downloader

- WhatsApp: `.play <YouTube/TikTok/X URL>` (video dan MP3; lirik hanya jika LRC tersinkron tersedia), `.mp3 <URL>` (audio), `.tt <URL>` (video + audio).
- Telegram owner: `/play <URL>`, `/mp3 <URL>`, `/tt <URL>`.
- NaZe (`NAZE_API_KEY`) dicoba sebagai layanan luar bila dikonfigurasi, pengunduh lokal memakai `yt-dlp`; MP3 dan penggabungan video perlu `ffmpeg`. Batas file lokal 80 MB dan timeout dua menit. Pada trial 2 GB RAM / disk 3 GB, mulai dari pesan, menu, dan AI; kalau benar-benar mau menguji downloader, gunakan satu tautan pendek/file kecil, jangan jalankan beberapa konversi bersamaan. Provider dan situs sumber bisa mengubah aturan/API; kelolosan tes lokal tidak menjamin unduhan eksternal selalu tersedia.
- Termux: skrip instalasi tool tersedia di [`scripts/install-termux-media.sh`](../scripts/install-termux-media.sh). Pterodactyl tidak selalu memberi akses `apt`; gunakan egg/image yang sudah menyediakan tool atau biarkan unduhan lokal nonaktif.

## Catatan hosting

GitHub menyimpan dan membagikan source; bukan runtime hosting. Data harus persisten dan akses file `data/` dibatasi. Peringatan risiko hosting dan sizing lebih lengkap ada di [`SERVER-SPECS.md`](SERVER-SPECS.md). Baileys menggunakan protokol WhatsApp Web tidak resmi, sehingga sesi dapat perlu dipasangkan ulang. Jangan anggap layanan, pembayaran, AI, chat website, atau download publik aktif sebelum domain, env, storage, dan koneksi eksternal diuji pada server nyata.
