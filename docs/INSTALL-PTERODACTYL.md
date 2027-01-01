# Instal Toko Digital Lina di Pterodactyl / Tokopetro Universal

Panduan ini untuk source ZIP yang file `package.json`-nya langsung ada di root setelah diekstrak. Butuh egg Universal yang menyediakan **Node.js 22+** dan npm. Installer tidak mengubah egg, tidak mengisi token, dan tidak memasang/mengirim bot secara otomatis.

## 1. Upload source lengkap

1. Unduh `Toko-Digital-Lina-source-latest.zip`, unggah ke tab **Files** server, lalu extract di `/home/container` (folder kerja utama).
2. Pastikan `package.json`, `package-lock.json`, `linadigital.env.example`, `setup.sh`, dan `install-tools.sh` terlihat langsung di `/home/container`, bukan tersembunyi di dalam subfolder ZIP. Source ZIP tidak menyertakan file rahasia `linadigital.env`.
3. `bash setup.sh` membuat `linadigital.env` privat dari template hanya jika file itu belum ada; config yang sudah ada tidak ditimpa. Jangan tekan **Reinstall** bila file source sudah ada. Jangan hapus folder `data/`, karena menyimpan data aplikasi.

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

Untuk YouTube modern, yt-dlp perlu runtime JavaScript eksternal dan komponen `yt-dlp-ejs`. Instal versi terbaru beserta dependensi default ke folder lokal source dengan:

```sh
bash install-tools.sh --install
```

Sesudah instalasi, jalankan `bash install-tools.sh --check`: harus terlihat dukungan JS runtime dan `yt-dlp-ejs`. Downloader memakai Node.js 22+ (`--js-runtimes node`); skrip tidak memasang Node/ffmpeg dan tidak butuh root untuk `yt-dlp`, tetapi tetap perlu Python 3 + pip + koneksi internet saat instalasi. **ffmpeg harus sudah tersedia dari egg/server** untuk MP3 dan penggabungan audio-video. Restart proses bot setelah menginstal agar wrapper lokal masuk ke PATH. Pterodactyl Universal sering tidak memberi akses root, jadi skrip tidak akan mengubah sistem diam-diam. Bila kamu memang punya server Debian/Ubuntu dengan akses root dan ruang disk cukup, `bash install-tools.sh --system` memasang ffmpeg/Python lewat apt lalu yt-dlp. Pada egg tanpa root, minta host menambahkan ffmpeg atau pilih image Node yang menyediakannya.

Skrip ini hanya memasang alat umum, bukan kredensial, tidak mengaktifkan fitur downloader, dan tidak melewati batas media. Server 1 GB RAM / 3 GB disk sebaiknya tetap di mode uji ringan dan jangan mengunduh video panjang/banyak sekaligus.


### 3b. Impersonation untuk TikTok/Shorts (opsional, gratis)

TikTok membalas **HTTP 403** kalau yt-dlp tidak punya paket `curl_cffi` di lingkungan
Python yang sama. Setelah `bash install-tools.sh --install`:

```bash
command -v yt-dlp; python3 -m pip show yt-dlp 2>/dev/null | head -3; pipx list 2>/dev/null | grep -i yt-dlp
pipx inject yt-dlp curl_cffi                     # bila yt-dlp dari pipx
python3 -m pip install -U "yt-dlp[default]" curl_cffi   # bila dari pip
yt-dlp --impersonate list                        # harus menampilkan target chrome-*
```

Lalu isi `YT_DLP_IMPERSONATE=chrome-131` di `linadigital.env` dan restart.
`node scripts/diagnose-toko.js` (bagian **KOMPONEN UNDUHAN**) melaporkan statusnya.

## 4. Isi konfigurasi paling akhir

File config runtime ada di root: `linadigital.env`; installer membuatnya dari `linadigital.env.example` bila belum ada, dengan izin file privat dan tanpa menimpa config yang sudah ada. File runtime diabaikan Git dan tidak disertakan di ZIP. Buka via **Files → linadigital.env** setelah setup. Jangan kirim token, password, API key, nomor rekening, atau kode pairing lewat chat. Nilai panel Environment/Startup mengalahkan nilai dari file.

Minimal untuk menyalakan website dan agent Telegram privat:

- `PORT`: port allocation panel. Jika Pterodactyl menyediakan `SERVER_PORT`, aplikasi memakainya sebagai allocation aktif meski ada nilai `PORT` lama. Bila egg tidak menyediakan `SERVER_PORT`, isi `PORT` dengan angka allocation di panel; Console harus menunjukkan port itu setelah start. Aplikasi bind ke `0.0.0.0`.
- `NODE_ENV=production` dan `COOKIE_SECURE=true` hanya bila HTTPS/reverse proxy aktif.
- `OWNER_PASSWORD`: password unik, minimal 12 karakter.
- `TELEGRAM_OWNER_BOT_TOKEN`: token bot owner privat.
- Isi `OWNER_CHAT_ID` secara privat di `linadigital.env` dan set `TELEGRAM_MODE=polling`.
- AI opsional: isi satu dari `AI_GEMINI_KEY_1`, `AI_GROQ_KEY_1`, atau `AI_OPENROUTER_KEY_1`. Provider owner dan AI pelanggan berbeda; batas AI pelanggan tidak bisa diatur pelanggan.

AI pelanggan WhatsApp `.aim`/`.aic` secara default memiliki batas 5 permintaan per user per hari; owner bisa mengubahnya dari chat privat `@AccountStoreID_bot` dengan `/customer-ai on`, `/customer-ai off`, atau `/customer-ai limit <1–20>`. Nilai awal dapat disetel lewat `CUSTOMER_AI_ENABLED` dan `CUSTOMER_AI_DAILY_LIMIT`; data kuota menyimpan ID samaran, bukan nomor telepon. Owner code-agent terpisah bisa membaca source aman, menyiapkan patch satu file, melihat diff, menerapkan setelah perintah konfirmasi, membuat backup, menjalankan tes terisolasi dan otomatis rollback bila tes gagal. Scope dibatasi file source proyek, tanpa shell bebas, edit secret/test/dependency, deploy, push, atau restart otomatis. Lihat `/code-help` di bot owner untuk daftar perintah.

Untuk bot pelanggan `@NILADIGITAL_bot`, isi token **terpisah** ke `TELEGRAM_STORE_BOT_TOKEN`. Pembelian berbayar tetap tertutup sampai harga, stok, dan nomor DANA/GoPay tujuan benar-benar kamu siapkan. DANA/GoPay diverifikasi manual, bukan auto-payment. Nomor bantuan dikonfigurasi privat melalui `SUPPORT_PHONE`. Jangan gunakan nomor tersebut sebagai tujuan pembayaran.
Menu `/start` Telegram dan menu WhatsApp mengambil ilustrasi anime berlisensi terbuka dari Wikimedia Commons, lalu menampilkan kredit pencipta/lisensi/sumber. Tidak memakai scraping Google Images atau API key; hasil di-cache 10 menit. Jika Commons tidak tersedia, menu Telegram memakai gambar lokal yang sudah ada; menu WA tetap tersedia sebagai teks.

WhatsApp mati secara default. Aktifkan hanya setelah konfigurasi owner dan izin penggunaan siap dengan `WHATSAPP_ENABLED=1`. Baileys memakai protokol WhatsApp Web tidak resmi, tidak dijamin stabil dan nomor dapat terkena pembatasan platform. File sesi tetap privat di `data/auth/`, jangan bagikan atau unggah ke GitHub.

## 5. Start dan cek

Start server dari panel. `npm start` menjalankan website dan proses Telegram/WhatsApp yang diaktifkan melalui config. Cocokkan port yang dicetak saat startup dengan allocation panel sebelum menguji akses web; DNS sendiri tidak meneruskan port dan belum berarti HTTPS/domain sudah aktif. Polling Telegram tidak butuh domain; website publik perlu domain + HTTPS. Cek Console untuk pesan startup, lalu tes hanya DM bot owner dengan `/ping` atau `/menu`. Jangan kirim pesan tes ke grup/pelanggan. Tidak ada token nyata, nomor WhatsApp, pembayaran, key AI, atau layanan luar yang diuji oleh ZIP ini.

## 6. Data dan batas

Pertahankan `data/` pada volume persisten dan satu proses aplikasi saja. Backup folder ini secara privat. Installer dan source ZIP tidak membuktikan layanan telah dideploy; bot live baru berjalan setelah token dikonfigurasi sendiri dan koneksi dites pada server. Rincian fitur dan batas ada di `README.md` dan `docs/SERVER-SPECS.md`.
