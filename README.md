# Toko Digital Lina + Telegram owner agent

Website Toko Digital Lina, agent AI Telegram owner, dan komponen bot WhatsApp opsional berada dalam satu repo Node.js yang sama. Setup aktif Telegram-only; WhatsApp tidak dijalankan kecuali diaktifkan terpisah. Website punya katalog, permintaan pesanan, chat pelanggan ↔ owner, inbox owner, dan unggahan bukti transfer yang disimpan lokal. Bot WhatsApp Baileys berada di `bot/`. Server web dan bot dijalankan sebagai dua proses dari satu folder repo; tidak perlu memindahkan source ke repo lain.

## Jalankan sekarang di komputer sendiri

Butuh Node.js 22+ dan npm. Repo GitHub saja bukan hosting: untuk dipakai dari perangkat lain, aplikasi harus berjalan di komputer/server yang menyala dan bisa diakses lewat HTTPS.

1. ZIP ini sudah menyertakan `linadigital.env` kosong di root. Isi file itu secara privat; jika meng-clone repo, salin `linadigital.env.example` menjadi `linadigital.env`. Runtime Node otomatis membaca file ini (atau variabel rahasia dari panel hosting).
2. Isi `OWNER_PASSWORD` dengan password unik minimal 12 karakter. Jangan commit nomor bantuan (`SUPPORT_PHONE`) atau ID Telegram owner (`OWNER_CHAT_ID`); isi keduanya hanya di konfigurasi privat.
3. Di server Pterodactyl/Tokopetro Universal, extract ZIP sampai `package.json` ada di root, lalu Console: `bash setup.sh`. Startup panel: `npm start`. Untuk komputer lokal, gunakan `npm ci`, `npm test`, lalu `npm start`.

4. Buka `http://localhost:3000/` untuk toko dan `http://localhost:3000/owner` untuk inbox owner. Ganti port melalui `PORT` bila diperlukan.

`npm start` menjalankan website dan layanan Telegram yang tokennya diisi, yaitu store poller dan/atau agent owner. WhatsApp tidak dijalankan secara default. `npm run start:web` menjalankan website saja; `npm run start:telegram` menjalankan agent owner; `npm run start:telegram-store` menjalankan bot pelanggan. Tidak perlu nomor pairing WA untuk memakai menu. Pertahankan folder `data/` untuk state Telegram, chat, dan file.

## Yang aktif sekarang

- **Chat dua arah:** pelanggan dapat chat lewat browser, owner membalas dari `/owner`. Identitas tidak dibatasi nomor telepon dan website tidak meminta nama/email. Riwayat tersimpan lokal di server.
- **Pesanan:** Bot WhatsApp Rp6.000/25 hari dan Bot Telegram Rp5.000/25 hari. Total checkout website menghitung add-on Free Rp0, Standard Rp3.000, Pro Rp6.000, Ultra Rp8.000 dan biaya layanan Rp129. Paket website lama masih memakai nominal draft 25 hari; harga durasi lain perlu konfirmasi owner. Di bot Telegram, Free tepat Rp0; paket berbayar memakai harga per durasi yang wajib dikonfigurasi sebelum bisa checkout. Pembayaran manual diverifikasi owner.
- **DANA/GoPay:** pilihan metode tampil di checkout, tetapi nomor tujuan dan gateway pembayaran belum dikonfigurasi di repository. Owner memeriksa pembayaran secara manual; persetujuan tidak mengaktifkan atau memasang bot otomatis.
- **Bukti transfer:** opsional, JPEG/PNG/WebP maksimal 1 MB, signature gambar diverifikasi. File tersimpan di `data/uploads/`, tidak bisa diunduh publik; hanya owner atau pemilik chat dengan token dapat membukanya. Pengguna dapat menghapus chat, pesanan, dan lampiran terkait.
- **Pengunduh:** `.play <tautan>`, `.mp3 <tautan>`, dan `.tt <tautan>` di WhatsApp; Telegram punya `/play`, `/mp3`, `/tt`, `/lirik`, `/cekdownloader`, `/antrean`. Satu perintah `/play`/`/tt` mengirim **MP4 + MP3 + lirik `.lrc`**; tangga kualitas otomatis 1080p→720p→480p→360p→240p→144p (pilih sendiri: `/play <tautan> 240p`), dan caption file selalu menampilkan judul, durasi, resolusi, ukuran. Lirik dari API terbuka LRCLIB, plus sinkronisasi berlabel ESTIMASI untuk lirik yang kamu tempel sendiri. Details + cara pasang: [docs/PANDUAN-DOWNLOADER.md](docs/PANDUAN-DOWNLOADER.md). Supaya disk kecil tidak meluap, hasil download otomatis disapu: salinan server dihapus setelah terkirim (`MEDIA_DELETE_AFTER_SEND=on`), file yatim/folder kerja `yt-*` dan file >24 jam dibersihkan berkala, dan owner bisa cek lewat `/cekdisk`, `/bersihin` (dry-run) lalu `/bersihin ya`. Whitelist hanya `data/downloads` + `data/media` — `data/telegram-store.json`, titipan, approvals, sesi WhatsApp, `.env`, dan cookies tidak pernah disentuh. Layanan NaZe opsional dicoba lebih dulu, lalu pengunduh lokal memakai `yt-dlp` terbaru dengan runtime JS Node.js 22+ dan `yt-dlp-ejs` untuk YouTube (MP3/video butuh `ffmpeg`). Sumber YouTube/TikTok/X; hanya unduh konten yang berhak kamu simpan. Batas proses 80 MB, tapi mode uji membatasi input/hasil ke 8 MB, proses ke 5 detik, dan antrean media maksimal enam permintaan per shared data directory.
- **AI umum:** `.ai` pada agent Telegram memakai tiga provider owner yang terpasang: Gemini, Groq, OpenRouter. Mode `auto` bergantian ke provider berikutnya sesudah jawaban sukses. HTTP 429 berhenti untuk request itu dan tidak mencoba key/provider lain. Slot kosong dilewati; key tambahan hanya diisi owner melalui panel server privat. Agent Telegram hanya memakai tiga provider itu; tidak ada provider keempat/legacy pada setup private agent ini.
- **Owner-only key management:** di chat pribadi owner pada `@AccountStoreID_bot`, `/o` menampilkan panel dan `/keys` menunjukkan slot/status tanpa key penuh. Pemetaan owner: `v1=Gemini`, `v2=Groq`, `v3=OpenRouter`; slot ditulis `v1-1`, `v1-2`, `v2-1`, dst. Env privat: `AI_GEMINI_KEY_1..3`, `AI_GROQ_KEY_1..3`, `AI_OPENROUTER_KEY_1..3`. Isi nilai hanya di `linadigital.env` privat/panel server, bukan lewat chat. `/usekey-v1-2` memilih slot yang sudah diisi, `/useprovider-v1` memilih Gemini, dan `/useprovider-auto` mengaktifkan rotasi antar provider setelah sukses. Nilai secret yang dikirim melalui chat ditolak dan tidak disimpan. Key tidak dicetak di balasan atau log. Key dalam provider yang sama tidak diputar otomatis; auto mode hanya bergantian provider sesudah respons sukses.
- **Panel operator owner:** daftar permintaan pesanan, pelanggan terverifikasi, status suspend/restore/cabut akses dengan konfirmasi cabut, audit log, dan pembaruan otomatis setiap 7 detik. Sistem ini hanya memperbarui registry/status order lokal; belum memutuskan worker/proses bot pelanggan karena provisioning multi-customer belum terhubung. Status “aktif” tidak membuktikan proses bot benar-benar hidup. Panel juga memakai password, cookie HTTP-only, CSRF guard, dan rate limit.

## Kapasitas pelanggan dan upgrade server

- Batas awal `CUSTOMER_BOT_CAP=2`, batas keras kode **4 slot bot pelanggan per server**. Backend menyimpan registri slot terpisah yang disinkronkan dengan pesanan pemegang slot (menunggu transfer/verifikasi, disetujui/diproses/selesai manual, atau `aktif_manual`); startup memigrasikan pesanan lama dan menolak batas di bawah slot yang masih terpakai. Chat/pesanan pemegang slot tidak bisa dihapus pelanggan sampai owner melepas slot. Pesanan di luar slot otomatis berstatus `daftar_tunggu`, tanpa harga/biaya, bukti yang disertakan tidak disimpan, dan pelanggan diberi instruksi untuk tidak transfer.
- Owner hanya boleh memindahkan daftar tunggu ke status pemegang slot kalau slot tersedia. Gunakan `slot_dilepas` hanya setelah pesanan dibatalkan/ditolak atau bot benar-benar nonaktif/kedaluwarsa; slot jangan dibebaskan saat bot masih berjalan. Pelanggan baru masuk daftar terverifikasi setelah owner mengubah status secara manual; permintaan pending tetap dipisahkan. Suspend/cabut mencatat status dan audit, tetapi belum menegakkan akses pada worker bot pelanggan. Ini pencatatan kapasitas manual, bukan provisioning atau pemantauan proses bot otomatis.
- Upgrade **RAM 4 GB, CPU 150%, disk minimal 6 GB** adalah prasyarat target untuk meninjau kenaikan, bukan jaminan jumlah pelanggan yang aman. Sebelum naik, cek alokasi nyata di panel hosting (bukan angka paket/target), pemakaian aktual RAM/CPU/disk, restart/crash, uptime, dan antrean unduhan. Pantau stabil sekurangnya 24 jam; naik bertahap 2 → 3 → 4. Belum ada integrasi Pterodactyl untuk membaca metrik ini.
- Untuk persetujuan manual setelah verifikasi, set nilai yang sama di panel server, misalnya `CUSTOMER_BOT_CAP=3` dan `CAPACITY_APPROVED_CAP=3`, lalu restart; maksimum 4. Kode menolak batas lebih dari 2 bila approval tidak cocok, dan menolak angka di atas 4. Jangan memberi agent Telegram hak untuk membeli/mengubah paket server atau menaikkan batas tanpa konfirmasi eksplisit owner. Integrasi pemeriksaan kapasitas website melalui agent belum tersedia; toko Telegram memakai stok konfigurasionalnya sendiri dan belum berbagi reservasi dengan website.
- File store saat ini hanya aman untuk **satu proses backend**; jangan jalankan beberapa replica Node yang menerima order. Kunci serialisasi mencegah dua checkout website mengisi slot yang sama pada satu proses. Sebelum scale-out atau aktivasi bot pelanggan otomatis, pindahkan kapasitas/order ke database dengan transaksi/unique reservation atomik.
- Sebelum menyalakan unduhan untuk banyak bot pelanggan, terapkan limiter bersama seluruh WhatsApp/Telegram: **1 unduhan aktif per server, antrean maksimal 2, sisanya ditolak/di-retry**, dengan batas ukuran/waktu dan penghapusan berkas sementara. Smoke-test mode sekarang memakai antrean file bersama untuk proses media WhatsApp/Telegram: satu pekerjaan aktif dan satu menunggu, input/hasil maksimal 8 MB, durasi olah video 5 detik. Jika ada lebih dari satu proses Node, semuanya wajib memakai volume data/resource-queue yang sama. Ini bukan batas khusus downloader eksternal bila provider mengembalikan hasil di luar handler; tetap uji satu request dulu.

## Belum aktif, jangan dianggap sudah dijual sebagai fitur langsung

- Di bot Telegram, alur `/start` pembelian/saldo sudah tersedia untuk diuji secara lokal dengan state JSON. Harga berbayar, nomor DANA/GoPay, stok, dan VIP terms kosong secara default; Free selalu Rp0. Pembayaran otomatis, portal custom token HTTPS, provisioning/deploy bot pelanggan, dan satu database bersama dengan website belum tersedia.
- Target kapasitas DKEY 1 user atau 10+ user dengan jarak 30 detik belum menjadi aturan runtime yang diuji.
- Kode demo `RB-DEMO-` dan onboarding setelah persetujuan owner (nomor WhatsApp format internasional `+62…` dan nama bot) belum menghasilkan aktivasi otomatis. Owner harus melanjutkan setup secara manual.
- API key belum otomatis disediakan. Agent pribadi baru berjalan setelah owner menyiapkan setidaknya satu dari tiga provider key melalui panel privat.
- **Telegram owner-agent:** tersedia polling untuk Pterodactyl/Node persisten dan webhook Vercel opsional. Fitur owner: chat AI natural, waktu WIB, cek website publik, baca file raw GitHub publik, menu/status, provider/key status tersamar, pencarian web/YouTube, unduh media, cuaca BMKG, terjemahan, kamus, game, generate gambar, sticker/olah foto-video. Agent hanya membalas DM pemilik; fitur moderasi/grup tidak berjalan. Fitur media butuh ffmpeg/yt-dlp; unduhan Telegram diproses lokal/layanan eksternal dan batas file Telegram sekitar 20 MB untuk input, 50 MB untuk kirim. `.play` memakai LRCLIB untuk mencari LRC tersinkron dan hanya mengirim bila timestamp tersedia. AI/media tetap butuh layanan dan koneksi luar. State game/aturan grup tersimpan di proses/folder `data/` pada host persisten. Gmail/YouTube OAuth per pengguna, kendali Chrome, akses GitHub privat, moderasi desahan otomatis, serta pemulihan deskripsi grup belum tersedia. Belum ada token nyata yang dipasang atau uji koneksi live.

## Komponen tambahan untuk TikTok / Shorts (curl_cffi, gratis)

TikTok (termasuk link `vt.tiktok.com` dan Shorts tertentu) menolak permintaan otomatis dari
server baru dengan **HTTP 403**, dan yt-dlp versi berapa pun tetap gagal kalau lingkungan
Python-nya tidak punya paket impersonation `curl_cffi`. Ini bukan bug bot dan bukan layanan
berbayar — cuma dependensi opsional yt-dlp.

Deteksi dulu yt-dlp terpasang lewat apa (yang mana pun boleh, asal **sama** dengan
environment yt-dlp):

```bash
command -v yt-dlp
python3 -m pip show yt-dlp 2>/dev/null | head -3
pipx list 2>/dev/null | grep -i yt-dlp
```

Lalu pasang:

```bash
# kalau yt-dlp dipasang via pipx
pipx inject yt-dlp curl_cffi

# kalau yt-dlp dipasang via pip / python3 -m pip
python3 -m pip install -U "yt-dlp[default]" curl_cffi
```

Verifikasi dan aktifkan:

```bash
yt-dlp --impersonate list          # harus muncul target seperti chrome-131
yt-dlp -F "https://vt.tiktok.com/<link>"   # tes manual, tidak boleh 403 lagi
```

Isi `YT_DLP_IMPERSONATE=chrome-131` di `linadigital.env`, lalu restart bot supaya yt-dlp
dipanggil dengan `--impersonate`. Kalau variabel itu kosong, bot tidak menambahkan flag
(aman untuk yt-dlp lama atau lingkungan tanpa curl_cffi).

Cek kondisi server dari bot atau terminal:

```bash
cd ~/toko-bot && node scripts/diagnose-toko.js    # bagian "KOMPONEN UNDUHAN"
# atau dari chat: .mediacek (WhatsApp)
```

Output yang berarti:

- `impersonation: ADA (N target ...)` → curl_cffi sudah kebaca; kalau `YT_DLP_IMPERSONATE`
  masih kosong, isi lalu restart.
- `impersonation: TIDAK ADA (curl_cffi belum terpasang ...)` → jalankan perintah di atas.
- `yt-dlp: TIDAK JALAN` → yt-dlp tidak ada di PATH yang dipakai proses bot (periksa
  `YT_DLP_PATH`).

Pesan ke user sudah disaring: kegagalan yt-dlp tidak lagi menampilkan stderr mentah
(`ERROR:`/`WARNING:`/ID video), melainkan penjelasan singkat seperti
"sumber menolak akses (HTTP 403), butuh curl_cffi di server". Detail mentah tetap masuk
log server supaya bisa dicek tanpa dibocorkan ke chat.

## Layanan media opsional (fallback) dan caramengisinya

| Nama variabel | Isi | Efek kalau kosong |
| --- | --- | --- |
| `NAZE_API_KEY` | key layanan NaZe (lihat docsprovider di repo) | jalur cadangan `.genefoto` / unduhan online mati; bot balas **"Layanan media belum dikonfigurasi oleh owner"** |
| `DKEY_API_KEY` | key DKey (sticker/audio/media tambahan) | fitur yang bergantung DKey tidak jalan, bot bilang belum dikonfigurasi |
| `YT_DLP_PATH` | path yt-dlp bila tidak di PATH standar | bot pakai `yt-dlp` dari PATH |
| `FFMPEG_PATH`, `FFPROBE_PATH` | path ffmpeg/ffprobe non-standar | pakai `ffmpeg`/`ffprobe` dari PATH |
| `YT_DLP_IMPERSONATE` | contoh `chrome-131` (lihat bagian curl_cffi) | flag tidak dikirim, TikTok/Shorts kena 403 |
| `MENU_IMAGE`, `MENU_IMAGE_URL`, `MENU_AUDIO`, `MENU_AUDIO_URL` | aset menu | menu teks polos tanpa gambar/audio |
| `AI_GEMINI_KEY_1..3`, `AI_GROQ_KEY_1..2`, `AI_OPENROUTER_KEY_1..2` + `AI_*_ACTIVE_SLOT` | key AI per slot | balasan AI balas **"Layanan AI belum dikonfigurasi oleh owner"** |

Isi nilainya **langsung di `linadigital.env` di server** (jangan pernah lewat chat), lalu
`chmod 600 linadigital.env` dan restart penuh. `node scripts/diagnose-toko.js` hanya
menampilkan `terisi`/`KOSONG`, tidak pernah isinya.

## Perintah owner baru (batch voucher, tier, anime)

Semuanya **owner-only** (harus `OWNER_CHAT_ID` yang cocok, dibaca saat proses start — jadi
perlu restart penuh setelah mengisi variabel itu). Tidak ada perintah pelanggan yang berubah.

| Perintah | Fungsi |
| --- | --- |
| `/addcode` | tanya-jawab bikin kode voucher: `Langkah 1/4` jenis (saldo/diskon/tier) → `Langkah 2/4` nilai → kunci kode → batas pakai → konfirmasi `ya`. |
| `/addcode list` · `/addcode hapus <KODE>` | lihat/hapus kode. Kode disimpan di `data/telegram-store.json`, aktif tanpa restart. |
| `/kode ...` | alias kompatibel: `/kode list`, `/kode tambah BONUS10K saldo 10000 5`, `/kode hapus BONUS10K`. Urutan `KODE` dan jenis boleh ditukar. |
| `/give` (alias `/grant`) | `saldo` / `kode` / `tier` / `anime` / `info` ke user tertentu. Semua perlu konfirmasi `ya` (kecuali `info` yang baca-saja) dan tercatat di ledger + auditLog. |
| `/anime [kategori]`, `/animes`, `/fotoanime` | kirim 1 foto anime dari nekos.best **ke owner saja**, wajib sertakan kredit artist + sumber. |
| `/reqanime <nama judul>` | cari judul lewat Jikan, hasil dilaporkan apa adanya (kalau gagal unduh, dikatakan gagal). |
| `/batal` | hentikan alur tanya-jawab yang sedang berjalan. |

Aturan nominal (biar tidak ada lagi "angka valid ditolak"):

- Owner (kode voucher, `give saldo`): angka bulat polos — `10000` diterima; `999` ditolak
  (minimum Rp1.000); `10.000` / `10,000` ditolak dengan saran `10000`; `10rb` ditolak.
  Batas: `ADDCODE_MIN_IDR` (default 1000) dan `ADDCODE_MAX_IDR` (default 1000000).
- Pelanggan (deposit): longgar — `Rp10.000`, `10.000`, `10 000`, `10000` sama-sama Rp10.000.
  Desimal ambigu (`10,50`) tetap ditolak supaya tidak salah catat.
- Telegram slash command tidak menerima tanda `+` di nama perintah, jadi pakai `/addcode`
  dan `/give`, bukan `/+saldo`.

Tier/langganan (default, bisa diubah di `MEMBERSHIP_TIERS`): Noob Rp500/5%, Human Rp1.000/8%,
Pro Rp2.000/16%, Sakti Rp5.000/28%, masa berlaku 30 hari, redeem berikutnya **menumpuk**
(bukan menimpa), kedaluwarsa otomatis dengan masa tenggang 3 hari. Paket "Off the Kings"
masih `aktif: false` karena besar diskonnya belum diputuskan owner.

## Batas unduhan per channel (penting)

Batas kirim platform berbeda, jadi target unduhan ikut channel-nya:

| Channel | MP4 | MP3 | Catatan |
| --- | --- | --- | --- |
| Telegram (bot owner/store, Bot API) | target standar **50 MB**, kualitas diturunkan otomatis sampai ±47 MB agar pasti terkirim | unduhan sampai **80 MB**, bitrate otomatis diturunkan agar muat kirim | kalau tetap tidak muat, hasil **tidak** dikirim sebagai tautan mentah: file disimpan di server (`data/downloads/outbox`, lihat `.riwayat`) dan user diberi pesan jujur |
| WhatsApp (Baileys) | target longgar **180 MB** (`MP4_MAX_MB`, `WA_SEND_LIMIT_MB`) | **80 MB** | kualitas tidak diturunkan paksa. Batas nyata WhatsApp per akun/perangkat bisa lebih kecil dan belum diverifikasi di server, jadi sebagian file besar bisa ditolak saat kirim |

Nilai bisa diatur owner lewat env: `TELEGRAM_SEND_LIMIT_MB`, `TELEGRAM_SEND_SAFE_MB`, `MP4_MAX_MB`, `MP3_MAX_MB`, `WA_SEND_LIMIT_MB`, `WA_SEND_SAFE_MB`, `VIDEO_AUTO_DOWNGRADE`, `MP3_AUTO_BITRATE`.
Semua job berat tetap berjalan satu per satu (1 worker), antrean maksimum 6 (owner didahulukan), dan menunggu kalau ruang disk di bawah ambang aman.

## Mode uji ringan server trial

`linadigital.env.example` menyalakan `SMOKE_TEST_MODE=1` secara default untuk trial saat ini (1 GB RAM, 100% CPU, 3 GB disk). Media dibatasi 8 MB dan 5 detik. Semua job downloader/media memakai satu slot FIFO bersama dan maksimal enam permintaan menunggu; job di antrean lanjut otomatis setelah giliran tiba. Job baru hanya mulai bila ruang disk kosong minimal 180 MB. Unduhan video dan audio diproses bergantian, bukan paralel. Antrean berlaku selama proses bot hidup; restart server membatalkan pekerjaan yang masih menunggu. Uji `.menu`, `.ping`, AI dengan key valid, chat/order lokal, dan `.sa` memakai video sangat kecil/pendek. Fitur AI eksternal butuh key/internet; pembayaran/QR, Telegram live, dan provisioning tetap belum bisa dianggap teruji tanpa akun/secret dan server nyata. Satu pekerjaan besar tetap bisa memakai lebih dari 180 MB; batas 180 MB adalah ruang kosong minimum sebelum mulai, bukan hard cap ukuran output. Jangan menguji unduhan panjang atau banyak bot pelanggan bersamaan di trial 1 GB RAM / 3 GB disk. Matikan smoke-test hanya setelah upgrade nyata dan pemantauan resource, bukan sekadar ubah env.

## Slot provider dan update key

Template variable ada di [`linadigital.env.example`](linadigital.env.example); file runtime yang dipakai bernama `linadigital.env`. Nama slot yang dipakai owner:

- `v1=Gemini`: `v1-1` → `AI_GEMINI_KEY_1`, `v1-2` → `AI_GEMINI_KEY_2`, `v1-3` → `AI_GEMINI_KEY_3`
- `v2=Groq`: `v2-1` → `AI_GROQ_KEY_1`, `v2-2` → `AI_GROQ_KEY_2`, `v2-3` → `AI_GROQ_KEY_3`
- `v3=OpenRouter`: `v3-1` → `AI_OPENROUTER_KEY_1`, `v3-2` → `AI_OPENROUTER_KEY_2`, `v3-3` → `AI_OPENROUTER_KEY_3`

Isi awal yang dimaksud adalah satu slot per provider: `v1-1`, `v2-1`, `v3-1`. Slot 2–3 boleh tetap kosong sampai owner menambahkan key baru di panel privat. Jangan kirim key melalui chat; daftar `/keys` hanya menunjukkan status slot dan nama variable, bukan nilainya. Mode auto bergantian setelah jawaban sukses. HTTP 429 tidak memicu retry ke key/provider lain untuk request yang sama.

Untuk menjalankan toko pelanggan di Pterodactyl, isi `TELEGRAM_STORE_BOT_TOKEN` dan `TELEGRAM_STORE_MODE=polling`; `npm start` menyalakan poller toko secara terpisah dari agent owner. Untuk mode webhook, set `TELEGRAM_STORE_MODE=webhook` dan `TELEGRAM_STORE_WEBHOOK_SECRET`, daftarkan endpoint `https://<domain>/api/telegram/store-webhook`. Agent privat owner memakai token lain: `TELEGRAM_OWNER_BOT_TOKEN`, `OWNER_CHAT_ID`, `TELEGRAM_MODE=polling`; webhook owner tetap memakai `/api/telegram/webhook` dan secret terpisah. Jangan aktifkan polling dan webhook untuk token yang sama. Nomor `SUPPORT_PHONE` hanya bantuan, bukan nomor pembayaran atau pairing WA.

## Bot toko pelanggan Telegram

`@NILADIGITAL_bot` memiliki menu profil/saldo, beli Telegram/WA, transfer saldo, VIP, bantuan, Bot Saya, deposit, dan redeem code. Flow pembelian memeriksa stok dan harga per durasi, menghasilkan Order ID, dan meminta verifikasi manual. Paket Free selalu Rp0 dan menunggu persetujuan owner. Metode bayar tidak diaktifkan sampai nomor tujuan dikonfigurasi; pembayaran tidak terdeteksi otomatis. Harga, stok, terms VIP, dan nomor DANA/GoPay belum diberikan, jadi field env masih kosong dan paket berbayar tertutup. `SUPPORT_PHONE` hanya nomor support.
Menu `/start` bot toko dan menu WA mengambil ilustrasi anime acak dari Wikimedia Commons, hanya dari lisensi CC0, domain publik, atau CC BY; kredit pencipta/lisensi/halaman sumber ikut dikirim. Hasil di-cache sementara 10 menit, tanpa API key; bila sumber gagal, Telegram memakai gambar lokal yang sudah ada dan WA tetap mengirim menu teks. Ini bukan scraping Google Images.

Data toko Telegram disimpan terpisah di `data/telegram-store.json` (volume persisten diperlukan); website memakai backend state tersendiri. Keduanya belum disatukan ke database bersama. Bot tidak menerima token bot pelanggan di chat dan belum melakukan provisioning/deployment otomatis. Lihat [`telegram/README.md`](telegram/README.md) untuk konfigurasi harga, stok, pembayaran manual, dan jalur setup.

## Spek server

Ringkasan sizing dan dependensi ada di [`docs/SERVER-SPECS.md`](docs/SERVER-SPECS.md). Rekomendasi gabungan website + WA + Telegram + olah media: **4 vCPU, RAM 8 GB, NVMe 40–60 GB, dan transfer 1 TB/bulan+**. Minimum uji ringan: 2 vCPU/4 GB/25 GB. Fitur video/download pakai layanan NaZe opsional (`NAZE_API_KEY`) lalu fallback ke `yt-dlp`; konversi MP3/video perlu `ffmpeg`, Python 3 dan `yt-dlp`. Panduan panel ada di [`docs/INSTALL-PTERODACTYL.md`](docs/INSTALL-PTERODACTYL.md). Root menyediakan `setup.sh`, `start.sh`, `install-tools.sh` (yt-dlp/ffmpeg), dan `MULAI-DARI-SINI.txt`; skrip Termux ada di `scripts/install-termux-media.sh`.

## Pindah nanti ke panel Pterodactyl

Repo ini dirancang untuk container Node.js 22+. Unggah/clone **repo yang sama**, set startup command `npm start`, set `PORT` sesuai allocation panel, dan masukkan variable dari `linadigital.env.example` di file root `linadigital.env` atau melalui Environment/Startup panel. Jika menggunakan ZIP ini, file kosong tersebut sudah tersedia; isi di file editor privat dan jangan commit/share setelah diisi. Setup aktif hanya menjalankan website + private Telegram owner-agent; WA dibiarkan mati. Sediakan volume persisten untuk seluruh `data/` dan batasi aksesnya. Set `NODE_ENV=production`; aktifkan `COOKIE_SECURE=true` hanya setelah HTTPS/TLS aktif. Lakukan backup terenkripsi dan jangan jalankan dua salinan agent dengan token yang sama.

Di komputer lokal, web dan bot dapat dicoba langsung. Agar pelanggan lain bisa mengakses dari internet, perlu host yang menyala serta domain/HTTPS atau reverse proxy; GitHub Pages tidak menjalankan API, chat, upload, atau bot. Website statis dapat dipasang di Vercel, tetapi backend pesanan/chat berbasis disk di repo ini perlu host Node persisten atau database sebelum dipakai publik di Vercel. Pengujian di sini tidak menghubungkan nomor WhatsApp, key API nyata, pembayaran, atau provider AI sungguhan.

Komponen Baileys WhatsApp bersifat opsional dan mati pada setup sekarang; tidak perlu nomor owner/pairing WA. Bila kelak sengaja diaktifkan, ia memakai protokol WhatsApp Web tidak resmi dan perlu konfigurasi terpisah.

## Data & privasi

Chat, pesanan, dan gambar disimpan di disk server tanpa enkripsi aplikasi. Token browser disimpan di localStorage dan hanya memberi akses ke chat tersebut; owner memakai password dan cookie HTTP-only. Data tetap ada sampai dihapus manual. Jangan kirim data sensitif. Untuk layanan publik sungguhan, tambahkan kebijakan retensi/penghapusan, database backup aman, HTTPS, proteksi abuse, dan pembatasan/retensi log.


## Draft paket Telegram

File [`KONFIG-NILA-STORE.txt`](KONFIG-NILA-STORE.txt) berisi template editable provider, harga/paket Lina, aturan masa/durasi AI, hasil riset reset rate-limit API, dan cara menghubungkan website statis ke backend. Harga website adalah draft lama dan harus dikonfirmasi sebelum dipakai; belum ada QR payment aktif. Bot Telegram menerima nomor DANA/GoPay dari environment, bukan nomor bantuan. Bot token pelanggan tidak boleh dikirim lewat chat; ON/OFF/RESTART baru layak diaktifkan setelah ada backend proses multi-tenant yang benar-benar mengelola dan melaporkan proses.


## Hosting website dan backend terpisah

Jalankan `npm run build:static` untuk membuat `dist/` berisi website statis; set `window.TOKO_CONFIG.apiBase` di `public/config.js` ke origin backend HTTPS sebelum build, lalu unggah `dist/` ke host statis. Di server Node/Pterodactyl, set `WEB_ORIGINS` ke origin website yang persis, gunakan HTTPS/reverse proxy, dan pertahankan `data/` pada volume persistent. Jika berada pada origin yang sama, biarkan `apiBase` kosong. QR belum disiapkan dan tidak dianggap aktif; pembayaran ditinjau manual. CORS allowlist menjaga API tidak terbuka untuk sembarang website.

Checkout website menerima paket Free/Standard/Pro/Ultra dan menghitung total nominal draft untuk masa 25 hari. QR statis hanya ditampilkan, pembeli harus memasukkan nominal sendiri, dan status tetap menunggu verifikasi manual. Alur dasar beli/saldo/deposit/transfer di `@NILADIGITAL_bot` tersedia dengan state terpisah dan verifikasi manual; nomor/harga/stok kosong sehingga paid checkout tetap tertutup. Database bersama dengan website, multi-user provisioning, auto payment verification, dan dynamic session enforcement belum live. Telegram private owner-agent kini menyimpan ringkasan teks terbaru dan arsip hasil /search dengan timestamp/elapsed aktual; /riset-terakhir melihat arsip, /lupamemori menghapusnya. Hasil pencarian dan memori agent hanya disimpan di DM owner; agent tidak mengirim ke channel atau user lain.

Durasi AI bertarget menyesuaikan beban sesi sesuai tabel di file konfigurasi, bukan reset kuota provider; perubahan ini belum diterapkan ke enforcement sesi pelanggan. Detail resmi reset provider ditulis di `KONFIG-NILA-STORE.txt`; batas tiap akun/model dapat berubah dan harus diverifikasi lewat header/API provider.
