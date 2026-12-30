# Instal Toko Digital Lina di Pterodactyl / Tokopetro Universal

Panduan ini untuk source ZIP yang file `package.json`-nya langsung ada di root setelah diekstrak. Butuh egg Universal yang menyediakan **Node.js 22+** dan npm. Installer tidak mengubah egg, tidak mengisi token, dan tidak memasang/mengirim bot secara otomatis.

## 1. Upload source lengkap

1. Unduh `Toko-Digital-Lina-source-latest.zip`, unggah ke tab **Files** server, lalu extract di `/home/container` (folder kerja utama).
2. Pastikan file `package.json`, `package-lock.json`, `linadigital.env`, `setup.sh`, dan `install-tools.sh` terlihat langsung di `/home/container`, bukan tersembunyi di dalam subfolder ZIP.
3. Jangan tekan **Reinstall** bila file source sudah ada. Jangan hapus folder `data/`, karena menyimpan data aplikasi.

## 2. Pasang dependencies project

Di tab Console, jalankan sekali:

```sh
bash setup.sh
```

Ini memasang dependency lewat `npm ci`, lalu menjalankan tes lokal. Jika panel tidak menerima shell script, jalankan perintah penggantinya:

```sh
npm ci --no-audit --no-fund
npm test
```

Di tab **Startup**, set command tepat:

```sh
npm start
```

Pastikan working directory tetap folder root. Root `package.json` sudah mengatur startup; website selalu dimulai, bot hanya dimulai jika environment bot terkait diisi. Untuk menjalankan manual dari Console gunakan `bash start.sh`.

## 3. Tool media opsional (yt-dlp / ffmpeg)

Cek tool yang disediakan egg:

```sh
bash install-tools.sh --check
```

Jika Python 3 dan pip tersedia, instal `yt-dlp` ringan ke folder lokal source dengan:

```sh
bash install-tools.sh --install
```

Tool lokal otomatis ditemukan saat aplikasi start. Skrip tidak butuh root untuk bagian `yt-dlp`, tetapi tetap perlu koneksi internet saat instalasi. **ffmpeg harus sudah tersedia dari egg/server** untuk MP3 dan penggabungan audio-video. Pterodactyl Universal sering tidak memberi akses root, jadi skrip tidak akan mengubah sistem diam-diam. Bila kamu memang punya server Debian/Ubuntu dengan akses root dan ruang disk cukup, `bash install-tools.sh --system` memasang ffmpeg/Python lewat apt lalu yt-dlp. Pada egg tanpa root, minta host menambahkan ffmpeg atau pilih image Node yang menyediakannya.

Skrip ini hanya memasang alat umum, bukan kredensial, tidak mengaktifkan fitur downloader, dan tidak melewati batas media. Server 1 GB RAM / 3 GB disk sebaiknya tetap di mode uji ringan dan jangan mengunduh video panjang/banyak sekaligus.

## 4. Isi konfigurasi paling akhir

File config runtime ada di root: `linadigital.env`. File itu kosong/aman di ZIP dan sudah diabaikan Git. Buka via **Files → linadigital.env** setelah source siap. Jangan kirim token, password, API key, nomor rekening, atau kode pairing ke chat. Bila lebih suka panel Environment/Startup, nilainya juga bisa diisi di sana; nilai panel mengalahkan file.

Minimal untuk menyalakan website dan agent Telegram privat:

- `PORT`: port allocation panel.
- `NODE_ENV=production` dan `COOKIE_SECURE=true` hanya bila HTTPS/reverse proxy aktif.
- `OWNER_PASSWORD`: password unik, minimal 12 karakter.
- `TELEGRAM_OWNER_BOT_TOKEN`: token bot owner privat.
- Isi `OWNER_CHAT_ID` secara privat di `linadigital.env` dan set `TELEGRAM_MODE=polling`.
- AI opsional: isi satu dari `AI_GEMINI_KEY_1`, `AI_GROQ_KEY_1`, atau `AI_OPENROUTER_KEY_1`.

Untuk bot pelanggan `@NILADIGITAL_bot`, isi token **terpisah** ke `TELEGRAM_STORE_BOT_TOKEN`. Pembelian berbayar tetap tertutup sampai harga, stok, dan nomor DANA/GoPay tujuan benar-benar kamu siapkan. DANA/GoPay diverifikasi manual, bukan auto-payment. Nomor bantuan dikonfigurasi privat melalui `SUPPORT_PHONE`. Jangan gunakan nomor tersebut sebagai tujuan pembayaran.

WhatsApp mati secara default. Aktifkan hanya setelah konfigurasi owner dan izin penggunaan siap dengan `WHATSAPP_ENABLED=1`. Baileys memakai protokol WhatsApp Web tidak resmi, tidak dijamin stabil dan nomor dapat terkena pembatasan platform. File sesi tetap privat di `data/auth/`, jangan bagikan atau unggah ke GitHub.

## 5. Start dan cek

Start server dari panel. `npm start` menjalankan website dan proses Telegram/WhatsApp yang diaktifkan melalui config. Polling Telegram tidak butuh domain; website publik perlu domain + HTTPS. Cek Console untuk pesan startup, lalu tes hanya DM bot owner dengan `/ping` atau `/menu`. Jangan kirim pesan tes ke grup/pelanggan. Tidak ada token nyata, nomor WhatsApp, pembayaran, key AI, atau layanan luar yang diuji oleh ZIP ini.

## 6. Data dan batas

Pertahankan `data/` pada volume persisten dan satu proses aplikasi saja. Backup folder ini secara privat. Installer dan source ZIP tidak membuktikan layanan telah dideploy; bot live baru berjalan setelah token dikonfigurasi sendiri dan koneksi dites pada server. Rincian fitur dan batas ada di `README.md` dan `docs/SERVER-SPECS.md`.
