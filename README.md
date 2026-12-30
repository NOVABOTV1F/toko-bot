# Toko Digital Lina + WhatsApp bot

Website Toko Digital Lina dan bot WhatsApp berada dalam satu repo Node.js yang sama. Website punya katalog, permintaan pesanan, chat pelanggan ↔ owner, inbox owner, dan unggahan bukti transfer yang disimpan lokal. Bot WhatsApp Baileys berada di `bot/`. Server web dan bot dijalankan sebagai dua proses dari satu folder repo; tidak perlu memindahkan source ke repo lain.

## Jalankan sekarang di komputer sendiri

Butuh Node.js 22+ dan npm. Repo GitHub saja bukan hosting: untuk dipakai dari perangkat lain, aplikasi harus berjalan di komputer/server yang menyala dan bisa diakses lewat HTTPS.

1. Salin `.env.example` menjadi `.env` di root repo.
2. Isi `OWNER_PASSWORD` dengan password unik minimal 12 karakter. Untuk menautkan WhatsApp owner, isi `OWNER_NUMBER` dan `PAIRING_NUMBER` dengan digit internasional tanpa tanda `+`. Jangan taruh key/token atau sesi WhatsApp di repo.
3. Di folder root repo, jalankan:

   ```sh
   npm install
   npm test
   npm start
   ```

4. Buka `http://localhost:3000/` untuk toko dan `http://localhost:3000/owner` untuk inbox owner. Ganti port melalui `PORT` bila diperlukan.

`npm start` menjalankan web dan bot di satu runtime lokal; jika env Telegram polling lengkap, agen Telegram ikut menyala. `npm run start:web` menjalankan website saja; `npm run start:bot` menjalankan bot saja. Saat bot meminta pairing, buka inbox owner, login, lalu tekan **Tampilkan kode pairing**. Kode hanya tampil sekali dan cepat kedaluwarsa; jangan bagikan. Setelah pairing, pertahankan folder `data/` agar sesi bot, chat, dan file tidak hilang. Jangan menaruh key di perintah WhatsApp; bila key pernah terkirim, rotasi melalui penyedia dan bersihkan salinan/backup chat bila tersedia.

## Yang aktif sekarang

- **Chat dua arah:** pelanggan dapat chat lewat browser, owner membalas dari `/owner`. Identitas tidak dibatasi nomor telepon dan website tidak meminta nama/email. Riwayat tersimpan lokal di server.
- **Pesanan:** Bot WhatsApp Rp6.000/25 hari dan Bot Telegram Rp5.000/25 hari. Total checkout website menghitung add-on Free Rp0, Standard Rp3.000, Pro Rp6.000, Ultra Rp8.000 dan biaya layanan Rp129. Paket berlaku 25 hari; harga durasi selain 25 hari harus disepakati owner. Nominal checkout adalah draft dan pembayaran tetap diverifikasi manual.
- **DANA/GoPay:** pilihan metode tampil di checkout, tetapi nomor tujuan dan gateway pembayaran belum dikonfigurasi di repository. Owner memeriksa pembayaran secara manual; persetujuan tidak mengaktifkan atau memasang bot otomatis.
- **Bukti transfer:** opsional, JPEG/PNG/WebP maksimal 1 MB, signature gambar diverifikasi. File tersimpan di `data/uploads/`, tidak bisa diunduh publik; hanya owner atau pemilik chat dengan token dapat membukanya. Pengguna dapat menghapus chat, pesanan, dan lampiran terkait.
- **Pengunduh:** `.play <tautan>`, `.mp3 <tautan>`, dan `.tt <tautan>` di WhatsApp; Telegram punya `/play`, `/mp3`, `/tt`. Layanan NaZe opsional dicoba lebih dulu, lalu pengunduh lokal perlu `yt-dlp` (MP3/video butuh `ffmpeg`). Sumber YouTube/TikTok/X; hanya unduh konten yang berhak kamu simpan. Batas proses 80 MB, tapi trial 2 GB RAM sebaiknya uji satu item kecil saja.
- **AI umum:** `.ai` di WhatsApp dan agen Telegram memakai slot provider yang tersedia, urutannya Gemini → Groq → OpenRouter. Isi satu provider saja juga cukup. Key kosong dilewati; slot aktif yang kosong diganti slot terisi pertama untuk provider itu. `.aim` dan `.aic` khusus memakai DKEY, terpisah dari tiga provider tersebut. Tidak ada perpindahan key otomatis untuk menghindari kuota: respons 429 menghentikan permintaan, sedangkan provider lain dicoba otomatis hanya untuk gangguan jaringan/HTTP 5xx. Pelanggan tidak melihat nama provider atau key.
- **Owner-only key management:** di chat pribadi nomor owner, `.o` atau `.aw` menampilkan panel; `.list key` menunjukkan status/versi tersamarkan, bukan key penuh. Provider: `1=Gemini`, `2=Groq`, `3=OpenRouter`; slot key 1–3. Set key hanya langsung ke `.env` privat atau environment panel, jangan pernah kirim key via WhatsApp. `.usekey-1-2` memilih slot yang sudah dikonfigurasi, `.useprovider-1` memilih backend Gemini, dan `.useprovider-auto` mengaktifkan pemilihan otomatis. Perintah key melalui chat ditolak dan tidak menyimpan secret. Key tidak dicetak di balasan atau log. Pergantian key tidak otomatis untuk menghindari batas kuota.
- **Halaman dan API owner:** password owner, cookie HTTP-only, CSRF guard untuk mutasi, rate limit, dan pairing code sementara yang hanya bisa dilihat lewat inbox owner.

## Kapasitas pelanggan dan upgrade server

- Batas awal `CUSTOMER_BOT_CAP=2`, batas keras kode **4 slot bot pelanggan per server**. Backend menyimpan registri slot terpisah yang disinkronkan dengan pesanan pemegang slot (menunggu transfer/verifikasi, disetujui/diproses/selesai manual, atau `aktif_manual`); startup memigrasikan pesanan lama dan menolak batas di bawah slot yang masih terpakai. Chat/pesanan pemegang slot tidak bisa dihapus pelanggan sampai owner melepas slot. Pesanan di luar slot otomatis berstatus `daftar_tunggu`, tanpa harga/biaya, bukti yang disertakan tidak disimpan, dan pelanggan diberi instruksi untuk tidak transfer.
- Owner hanya boleh memindahkan daftar tunggu ke status pemegang slot kalau slot tersedia. Gunakan `slot_dilepas` hanya setelah pesanan dibatalkan/ditolak atau bot benar-benar nonaktif/kedaluwarsa; slot jangan dibebaskan saat bot masih berjalan. Ini pencatatan kapasitas manual, bukan provisioning atau pemantauan proses bot pelanggan secara otomatis.
- Upgrade **RAM 4 GB, CPU 150%, disk minimal 6 GB** adalah prasyarat target untuk meninjau kenaikan, bukan jaminan jumlah pelanggan yang aman. Sebelum naik, cek alokasi nyata di panel hosting (bukan angka paket/target), pemakaian aktual RAM/CPU/disk, restart/crash, uptime, dan antrean unduhan. Pantau stabil sekurangnya 24 jam; naik bertahap 2 → 3 → 4. Belum ada integrasi Pterodactyl untuk membaca metrik ini.
- Untuk persetujuan manual setelah verifikasi, set nilai yang sama di panel server, misalnya `CUSTOMER_BOT_CAP=3` dan `CAPACITY_APPROVED_CAP=3`, lalu restart; maksimum 4. Kode menolak batas lebih dari 2 bila approval tidak cocok, dan menolak angka di atas 4. Jangan memberi agent Telegram hak untuk membeli/mengubah paket server atau menaikkan batas tanpa konfirmasi eksplisit Dawan. Integrasi pemeriksaan kapasitas melalui agent dan checkout Telegram pelanggan **belum live**.
- File store saat ini hanya aman untuk **satu proses backend**; jangan jalankan beberapa replica Node yang menerima order. Kunci serialisasi mencegah dua checkout website mengisi slot yang sama pada satu proses. Sebelum scale-out atau aktivasi bot pelanggan otomatis, pindahkan kapasitas/order ke database dengan transaksi/unique reservation atomik.
- Sebelum menyalakan unduhan untuk banyak bot pelanggan, terapkan limiter bersama seluruh WhatsApp/Telegram: **1 unduhan aktif per server, antrean maksimal 2, sisanya ditolak/di-retry**, dengan batas ukuran/waktu dan penghapusan berkas sementara. Handler saat ini belum punya antrean global lintas proses; jangan menganggap batas unduhan draft paket sebagai concurrency server yang sudah diberlakukan.

## Belum aktif, jangan dianggap sudah dijual sebagai fitur langsung

- Paket draft terbaru ada di [`KONFIG-NILA-STORE.txt`](KONFIG-NILA-STORE.txt): Free 20, Standard 60, Pro 120, Ultra tanpa kuota internal; sesi AI 1/2/4/7 jam. Pembelian Telegram lewat `/start`, QR pembayaran, kuota per pelanggan, provisioning, dan isolasi multi-pelanggan belum live.
- Target kapasitas DKEY 1 user atau 10+ user dengan jarak 30 detik belum menjadi aturan runtime yang diuji.
- Kode demo `RB-DEMO-` dan onboarding setelah persetujuan owner (nomor WhatsApp format internasional `+62…` dan nama bot) belum menghasilkan aktivasi otomatis. Owner harus melanjutkan setup secara manual.
- API key belum otomatis disediakan. AI umum baru berjalan setelah owner menyiapkan setidaknya satu provider key yang valid; DKEY hanya melayani `.aim`/`.aic`.
- **Telegram owner-agent:** tersedia polling untuk Pterodactyl/Node persisten dan webhook Vercel opsional. Fitur owner: chat AI natural, waktu WIB, cek website publik, baca file raw GitHub publik, menu/status, provider/key status tersamar, pencarian web/YouTube, unduh media, cuaca BMKG, terjemahan, kamus, game, generate gambar, sticker/olah foto-video, serta kontrol grup saat bot dan owner admin. Fitur media butuh ffmpeg/yt-dlp; unduhan Telegram diproses lokal/layanan eksternal dan batas file Telegram sekitar 20 MB untuk input, 50 MB untuk kirim. `.play` memakai LRCLIB untuk mencari LRC tersinkron dan hanya mengirim bila timestamp tersedia. AI/media tetap butuh layanan dan koneksi luar. State game/aturan grup tersimpan di proses/folder `data/` pada host persisten. Gmail/YouTube OAuth per pengguna, kendali Chrome, akses GitHub privat, moderasi desahan otomatis, serta pemulihan deskripsi grup belum tersedia. Belum ada token nyata yang dipasang atau uji koneksi live.

## Slot provider dan update key

Template semua variable ada di [`.env.example`](.env.example). Untuk server Pterodactyl, salin nama variable itu ke Startup / Environment Variables; untuk VPS lokal, salin `.env.example` menjadi `.env`. Nilai key tetap kosong pada GitHub. Gemini, Groq, dan OpenRouter masing-masing punya base URL per slot 1–3 dengan default endpoint resmi, serta tiga key slot. Gateway kustom harus HTTPS publik. Nama slot:

- Gemini: `AI_GEMINI_BASE_URL_1`–`_3` dan `AI_GEMINI_KEY_1`–`_3`
- Groq: `AI_GROQ_BASE_URL_1`–`_3` dan `AI_GROQ_KEY_1`–`_3`
- OpenRouter: `AI_OPENROUTER_BASE_URL_1`–`_3` dan `AI_OPENROUTER_KEY_1`–`_3`

Set `DEFAULT_AI_PROVIDER=auto`. Boleh isi Gemini saja, Groq saja, OpenRouter saja, atau gabungan. Slot 2–3 langsung dapat dipakai; slot kosong dilewati. Setelah menambah/mengganti key di panel server, simpan lalu restart server. Pilih slot aktif di WhatsApp owner dengan `.usekey-1-2` (angka pertama 1=Gemini, 2=Groq, 3=OpenRouter; angka kedua slot 1–3) atau Telegram `/usekey-1-2`. `.keys` / `.list key` menunjukkan status slot dan, di WhatsApp, bentuk key yang disamarkan, tidak pernah key penuh. Jangan masukkan key ke website, chat, atau GitHub. Provider 429 tidak otomatis dialihkan ke akun/key lain.

Untuk Telegram pada Pterodactyl, masukkan `TELEGRAM_BOT_TOKEN`, `OWNER_CHAT_ID` (angka chat ID owner), dan `TELEGRAM_MODE=polling` ke Startup/Environment Variables; `npm start` akan menjalankan agen lewat long polling tanpa domain Telegram. Untuk webhook Vercel, pilih `TELEGRAM_MODE=webhook`, isi `TELEGRAM_WEBHOOK_SECRET`, daftarkan URL `https://<domain>/api/telegram/webhook`; route monitor 6-jam perlu `MONITOR_URL` dan `CRON_SECRET`. Jangan aktifkan polling dan webhook bersamaan pada satu token. Baileys WhatsApp **tidak berjalan sebagai proses persisten di Vercel**; untuk semua fitur gunakan Pterodactyl/Node host persisten.

## Spek server

Ringkasan sizing dan dependensi ada di [`docs/SERVER-SPECS.md`](docs/SERVER-SPECS.md). Rekomendasi gabungan website + WA + Telegram + olah media: **4 vCPU, RAM 8 GB, NVMe 40–60 GB, dan transfer 1 TB/bulan+**. Minimum uji ringan: 2 vCPU/4 GB/25 GB. Fitur video/download pakai layanan NaZe opsional (`NAZE_API_KEY`) lalu fallback ke `yt-dlp`; konversi MP3/video perlu `ffmpeg`, Python 3 dan `yt-dlp`. Panduan panel ada di [`docs/INSTALL-PTERODACTYL.md`](docs/INSTALL-PTERODACTYL.md); skrip Termux ada di `scripts/install-termux-media.sh`.

## Pindah nanti ke panel Pterodactyl

Repo ini dirancang untuk container Node.js 22+. Unggah/clone **repo yang sama**, set startup command `npm start`, set `PORT` sesuai allocation panel, dan masukkan variable dari `.env.example` melalui Environment/Startup panel (jangan upload `.env`). Pastikan container mengizinkan outbound internet untuk koneksi WhatsApp dan AI. Sediakan volume persisten untuk seluruh `data/` dan batasi aksesnya. Set `NODE_ENV=production`; aktifkan `COOKIE_SECURE=true` hanya setelah HTTPS/TLS aktif. Lakukan backup terenkripsi dan jangan jalankan dua salinan bot dengan sesi yang sama.

Di komputer lokal, web dan bot dapat dicoba langsung. Agar pelanggan lain bisa mengakses dari internet, perlu host yang menyala serta domain/HTTPS atau reverse proxy; GitHub Pages tidak menjalankan API, chat, upload, atau bot. Website statis dapat dipasang di Vercel, tetapi backend pesanan/chat berbasis disk di repo ini perlu host Node persisten atau database sebelum dipakai publik di Vercel. Pengujian di sini tidak menghubungkan nomor WhatsApp, key API nyata, pembayaran, atau provider AI sungguhan.

Baileys adalah library tidak resmi yang memakai sesi WhatsApp Web; perubahan WhatsApp dapat memutus koneksi atau perlu pairing ulang. Ini bukan WhatsApp Business Platform resmi dan tidak menjamin uptime. Tes pairing dan semua koneksi eksternal harus dilakukan lagi di host tujuan.

## Data & privasi

Chat, pesanan, dan gambar disimpan di disk server tanpa enkripsi aplikasi. Token browser disimpan di localStorage dan hanya memberi akses ke chat tersebut; owner memakai password dan cookie HTTP-only. Data tetap ada sampai dihapus manual. Jangan kirim data sensitif. Untuk layanan publik sungguhan, tambahkan kebijakan retensi/penghapusan, database backup aman, HTTPS, proteksi abuse, dan pembatasan/retensi log.


## Draft paket Telegram

File [`KONFIG-NILA-STORE.txt`](KONFIG-NILA-STORE.txt) berisi template editable provider, harga/paket Lina, aturan masa/durasi AI, hasil riset reset rate-limit API, dan cara menghubungkan website statis ke backend. Harga Ultra Rp8.000 sudah disetel sebagai add-on; file QR `public/allpayment.png` harus diunggah manual dan QR statis tidak memverifikasi nominal. Bot token pelanggan tidak boleh dikirim lewat chat; ON/OFF/RESTART baru layak diaktifkan setelah ada backend proses multi-tenant yang benar-benar mengelola dan melaporkan proses.


## Hosting website dan backend terpisah

Jalankan `npm run build:static` untuk membuat `dist/` berisi website statis; set `window.TOKO_CONFIG.apiBase` di `public/config.js` ke origin backend HTTPS sebelum build, lalu unggah `dist/` ke host statis. Di server Node/Pterodactyl, set `WEB_ORIGINS` ke origin website yang persis, gunakan HTTPS/reverse proxy, dan pertahankan `data/` pada volume persistent. Jika berada pada origin yang sama, biarkan `apiBase` kosong. Upload QR milik owner sebagai `public/allpayment.png`; belum ada file QR atau pembayaran gateway di repo. CORS allowlist menjaga API tidak terbuka untuk sembarang website.

Checkout website menerima paket Free/Standard/Pro/Ultra dan menghitung total nominal draft untuk masa 25 hari. QR statis hanya ditampilkan, pembeli harus memasukkan nominal sendiri, dan status tetap menunggu verifikasi manual. Alur beli di Telegram, multi-user bot registry, auto payment verification, dan dynamic session enforcement belum live. Telegram private owner-agent kini menyimpan ringkasan teks terbaru dan arsip hasil /search dengan timestamp/elapsed aktual; /riset-terakhir melihat arsip, /lupamemori menghapusnya. Untuk salinan ke channel, isi `RESEARCH_CHANNEL_ID` dan beri bot izin kirim. Fitur ini belum mengirim hasil ke user ID lain.

Durasi AI bertarget menyesuaikan beban sesi sesuai tabel di file konfigurasi, bukan reset kuota provider; perubahan ini belum diterapkan ke enforcement sesi pelanggan. Detail resmi reset provider ditulis di `KONFIG-NILA-STORE.txt`; batas tiap akun/model dapat berubah dan harus diverifikasi lewat header/API provider.
