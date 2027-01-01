# Toko Digital Lina — Perubahan & Panduan Update Server

Repo: https://github.com/NOVABOTV1F/toko-bot · branch `main`
Baseline lama: `120026e` → fase 1: `7b8682e` → docs `ab74dd7` → **batch "diem total" `14cdde3`**

Catatan penting: semua angka tes di bawah adalah hasil `npm test` yang dijalankan di
working copy sandbox (Node v24.22.1). Belum ada tes live di server Tokopetro, karena
tidak ada akses server dari sisi saya.

## 1. Batch "diem total" + prefix 3 (commit `14cdde3`)

### 1.1 Poller tidak lagi mati diam-diam
- `telegram/polling-loop.js`: penolakan token **HTTP 401/404 tidak menghentikan proses**.
  Poller mencatat `authRejects`, mengirim log `[telegram-*] token ditolak Telegram (HTTP 401) ...
  Coba ulang tiap Ns`, lalu retry dengan backoff. Perilaku lama (langsung keluar) tetap bisa
  diaktifkan dengan `TELEGRAM_POLL_EXIT_ON_AUTH_FAILURE=1`.
- `scripts/start-all.js` sekarang menjalankan `scripts/service-supervisor.js`: tiap service
  (website, whatsapp-bot, telegram-customer-store, telegram-owner-agent) punya restart
  backoff sendiri (`SERVICE_RESTART=1`, default maks 25x), sehingga **satu service yang mati
  tidak ikut mematikan service lain**, dan exit tak terduga selalu dicetak.
- `telegram/store-poller.js` dan `telegram/poller.js` mencatat exit tak terduga + alasan.
- `scripts/diagnose-toko.js` (**read-only, aman untuk log**):
  `node scripts/diagnose-toko.js` (+ `--online` untuk cek DNS/HTTPS/`getMe`).
  Menampilkan: token terisi atau tidak (jumlah karakter, bukan nilainya), `@username` bot,
  status poller per proses (`okPolls`, `updateCount`, `consecutiveFailures`, `lastHttpStatus`),
  webhook aktif/tdk, sisa kuota, dan ketersediaan yt-dlp/ffmpeg + ruang disk.
  **Token & URL webhook tidak pernah dicetak.**

### 1.2 Prefix `!`, `/`, `.` serentak di bot toko
- Parser terpusat: `telegram/command-text.js` (Telegram) dan `bot/src/command-prefix.js` (WhatsApp).
- Bot toko menerima `menu`, `/menu`, `.menu`, `!menu` — sama semuanya. Daftarnya:
  `store`, `produk`, `price`, `harga`, `list`, `menu`, `bantuan`, `help`, `start`, `saldo`, `beli`, `order`.
- Prefix lain tetap dikenali selama format command benar; hint cara pakai dikirim sekali per chat.
- WhatsApp: `BOT_PREFIX` bisa daftar (mis. `.,!,/`), default `.` `!` `/`.

### 1.3 Perintah owner: jalan di bot owner/agent privat, bukan bot toko (tes unit, belum tes live)
- `/addsaldo <ID user> <nominal> [alasan]` - bukan `/+saldo` (nama slash command Telegram tidak
  boleh mengandung `+`). Validasi `store-state.js` `addStoreBalance()`: hanya owner (`OWNER_CHAT_ID`),
  ID angka 3-20 digit, nominal integer positif dengan batas `ADD_SALDO_MAX_IDR` default Rp1.000.000,
  user harus pernah menghubungi bot toko, tiap perubahan menulis ledger (`admin_credit`,
  `ref: manual-<uuid>`) + audit `add_saldo`, customer dapat notifikasi saldo.
- `/store-stock` (lihat stok) dan `/store-stock set <telegram|whatsapp> <free|standard|pro|ultra> <0-1000>`.
- `/acc <OrderID> [catatan]` / `/dld <OrderID> [catatan]` - approve/tolak order dengan validasi id &
  harga dari data order. Tidak ada aktivasi otomatis: pesan ke customer berbunyi jelas bahwa
  "disetujui belum berarti bot customer terpasang", ke owner ditegaskan status aktivasi BELUM otomatis.
- `/antrean` posisi job berat (dipakai bersama bot WhatsApp); `/mediacek` kesiapan yt-dlp/ffmpeg/disk.
- Grup: bot owner tetap diam; non-owner dapat hint yang di-rate-limit dan tanpa ID owner.

### 1.4 Alur download (dipakai `/play`, `/mp3`, `/tt` di Telegram & WhatsApp)
- Urutan tetap: **MP4 → MP3 → lirik**.
- Pesan kegagalan **berbeda per langkah**: `❌ MP4 GAGAL`, `❌ MP3 GAGAL`, `⛔ MP3 DIBATALKAN`
  (melewati batas durasi), `ℹ️ Lirik tidak tersedia`, `❌ ... GAGAL dikirim` (file siap tapi kirim gagal).
  Ringkasan `RINGKASAN terkirim: ... · gagal: ...` selalu muncul bila ada langkah yang gagal.
- Pesan progres ("sedang diunduh", "✅ MP4 terkirim") sekarang **disenyapkan** supaya chat tidak spam;
  aktifkan lagi dengan `DOWNLOAD_PROGRESS_MSG=1`.
- `bot/src/download-source.js` menolak URL yang bukan video (mis. YouTube Community Post
  `/post/...`) dengan pesan jelas, bukan error kosong.
- `bot/src/media-readiness.js` + `bot/src/queue-report.js` untuk `.mediacek` / `/mediacek` / `.antrean`.

## 2. Hasil tes (bukti nyata, dijalankan di sandbox)
- Perintah: `npm test` = `npm run check:web` + `npm --workspace bot run check`.
- Hasil pada `14cdde3`: **web 122 pass / 0 fail** + **bot 103 pass / 0 fail** = **225 tes, 0 gagal** (exit 0).
- `node --check` lulus untuk semua file yang disentuh.
- **DIBUKTIKAN BUKAN cuma klaim**: tes unit (prefix, parse command, alur download, supervisor,
  diagnose, store-state).
- **BELUM dibuktikan**: `npm start` di server Tokopetro, `getUpdates` live, unduhan nyata
  MP4/MP3 dari YouTube/TikTok, dan kirim file besar (batas kirim riil Telegram bot API praktis 50 MB,
  target unduh 200 MB). Semua ini perlu dites di server.

## 3. Status fitur yang diminta
| Fitur | Status |
| --- | --- |
| Poller tahan 401 + supervisor service | **ada + unit test** (belum dites live) |
| 3 prefix (`!`, `/`, `.`) bot toko | **ada + unit test** |
| `/addsaldo`, `/store-stock`, `/acc`, `/dld`, `/antrean`, `/mediacek` | **ada + unit test**, owner only |
| MP4 → MP3 → lirik, pesan gagal per langkah | **ada + unit test** |
| Batas durasi MP3 default 70 menit + notifikasi owner + cleanup | **ada** (blok preflight di `local-downloader.js`) |
| Antrean owner-prioritas, 1 worker, cap 6 | **ada** (`resource-queue.js`) |
| Target 200 MB | **ada** (`DOWNLOAD_MAX_MB`), tapi **belum diuji kirim riil** |
| `.ytscan` → `.ytmch` + alias | **sudah aktif** (dites di `music-flow.test.js`) |
| Download WhatsApp lewat alur baru | **ada + unit test** |
| Anime picture request (`anime`/`neko`) | batch berikutnya (lihat §5) |
| Redeem + tier Noob/Human/Pro/Sakti (30 hari) | **belum dikerjakan** |
| Channel pengumuman, `/addwa`, stok WhatsApp sisi user | **belum dikerjakan** |
| "hifup" | **belum dikerjakan** (arti fitur belum dijelaskan) |

## 4. Panduan update di server Tokopetro (jalankan sendiri dari panel)
```bash
cd ~/toko-bot
git status --short
# Kalau ada perubahan lokal: JANGAN `git reset`, `git clean`, atau `git checkout --`.
# Simpan dulu: git stash push -u -m "lokal-sebelum-update" (atau commit di branch lain).

git pull --ff-only origin main
git rev-parse --short HEAD     # harus 14cdde3 (cek juga di GitHub > commits)

# Dependencies TIDAK berubah di commit ini -> npm install tidak perlu.
# Jalankan hanya kalau npm pull menampilkan pesan dependency:
#   npm install

npm test                       # harus 225 pass, 0 fail
node scripts/diagnose-toko.js  # read-only, aman di-screenshot (tanpa token)
```
Lalu **restart penuh dari panel** (service `toko-bot`/`npm start`, bukan kill sebagian), dan pantau:
```
[start-all] service telegram-customer-store start
[start-all] service telegram-owner-agent start
```
- Kalau muncul `token ditolak Telegram (HTTP 401)`: token di `linadigital.env` tidak cocok —
  **jangan tempel token ke chat**. Cek ulang isi file di server (owner), lalu restart.
- Kalau `fetch failed`: jalankan `node scripts/diagnose-toko.js --online` dan kirim outputnya
  (sudah tersanitasi).
- Jangan `cat linadigital.env`, jangan hapus folder `data/` (isi saldo/order/stok).

Tes fungsi dari chat:
1. ke **bot toko**: `/menu`, `!menu`, `.menu` → harus dibalas ketiganya;
2. `store` / `produk` → daftar produk + stok;
3. dari chat owner: `/antrean`, `/mediacek`;
4. `/addsaldo <user_id> 1000` (user harus pernah chat dengan bot toko);
5. download 1 video publik pendek: `/play <url>` → MP4 dulu, lalu MP3, lalu lirik bila ada.

## 5. Rencana batch anime (SHA berikutnya)
- Mode kategori (sumber **terbukti hidup** dari sandbox, tanpa API key):
  `nekos.best` ±70 kategori, tiap hasil bawa `artist_name` + `source_url` untuk atribusi.
- Mode request karakter (`anime <nama>`): sumber ideal Jikan (`api.jikan.moe`) **belum bisa
  saya verifikasi** — koneksi dari sandbox timeout total (kemungkinan egress terbatas), jadi
  statusnya "belum terbukti" sampai dites di server. Fallback `api.waifu.im` gagal DNS.
- Pinterest / Google Images **ditolak** (tanpa API publik, scraping melanggar aturan mereka, rapuh).
- Wajib di implementasi: resize sisi terpanjang ≤1280 px, timeout ketat, file sementara dihapus,
  lewat `resource-queue.js`, cooldown per user, atribusi di caption, fallback teks jujur
  (tidak kirim link mentah saat unduhan gagal).

---

## 6. Batch 2027-01-01 — penyebab asli kegagalan TikTok + diagnosa impersonation

### Yang dibetulkan (kode di branch `main`, BUKAN bukti server sudah berubah)
1. **Pesan error yt-dlp tidak lagi mentah.** `bot/src/local-downloader.js` sekarang punya
   `classifyDownloadFailure()` / `friendlyDownloadFailure()`._stderr_ yt-dlp disaring:
   baris `ERROR:` / `WARNING:` / `DEBUG:`, URL, ID video panjang, dan token dibuang sebelum
   sampai ke chat. Detail mentah tetap ditulis ke **log server** (`logger.warn`) supaya owner
   bisa cek tanpa user melihat traceback.
2. **Klasifikasi baru** yang muncul ke user, per penyebab:
   - `IMPERSONATION` (ada teks "no impersonate target is available" / curl_cffi) →
     "Sumber ini menolak bot (butuh komponen curl_cffi di server, belum dipasang)…"
   - `BLOCKED_403` → HTTP 403, sarankan curl_cffi / tautan lain.
   - `RATE_LIMIT` (429), `SOURCE_UNAVAILABLE` (privat/dihapus/login/Community Post),
     `NETWORK` (DNS/socket), `UNSUPPORTED` (host belum didukung), `UNKNOWN` (jujur, tanpa traceback).
3. **`--impersonate` bisa diaktifkan owner.** Kalau `linadigital.env` diisi
   `YT_DLP_IMPERSONATE=chrome-131`, bot menambahkan flag itu ke panggilan yt-dlp
   (probe metadata dan unduh). Nilai kosong/`off`/`false` = flag tidak dikirim, jadi
   aman untuk yt-dlp lama atau server tanpa curl_cffi.
4. **`scripts/diagnose-toko.js`** menambah seksi **KOMPONEN UNDUHAN**: versi yt-dlp,
   ffmpeg/ffprobe, hasil `yt-dlp --impersonate list` (ADA/TIDAK ADA/tidak bisa dicek),
   status `YT_DLP_IMPERSONATE`, serta nama variabel `NAZE_API_KEY` / `DKEY_API_KEY`
   (hanya `terisi`/`KOSONG`, tidak pernah isinya).
5. **`.mediacek` (`bot/src/media-readiness.js`)** ikut melaporkan status curl_cffi + perintah
   pemasangannya, dan baris kunci layanan media online.
6. **Pesan fallback diperjelas**: "Layanan media online (NaZe) belum dikonfigurasi oleh owner:
   isi NAZE_API_KEY di linadigital.env lalu restart bot. Jalur yt-dlp lokal tetap dicoba."
7. **Dokumentasi**: README section "Komponen tambahan untuk TikTok / Shorts (curl_cffi, gratis)",
   tabel layanan media opsional (nama var, tanpa nilai), `docs/INSTALL-PTERODACTYL.md` §3b,
   dan `linadigital.env.example` (`YT_DLP_IMPERSONATE=` kosong + komentar).

### Langkah di server (dikerjakan owner, dari SSH/panel — bukan dari chat)
```bash
cd ~/toko-bot
git status --short            # kalau ada perubahan lokal: commit/stash dulu, jangan reset --hard
command -v yt-dlp; python3 -m pip show yt-dlp 2>/dev/null | head -3; pipx list 2>/dev/null | grep -i yt-dlp
```
Pasang **curl_cffi ke environment yang sama dengan yt-dlp**:
```bash
pipx inject yt-dlp curl_cffi
# ATAU
python3 -m pip install -U "yt-dlp[default]" curl_cffi
```
Verifikasi lalu aktifkan:
```bash
yt-dlp --impersonate list                     # harus muncul target seperti chrome-131
yt-dlp -F "https://vt.tiktok.com/YSJxSS8dD9/" # tes manual: tidak boleh 403 lagi
node scripts/diagnose-toko.js                 # baca bagian KOMPONEN UNDUHAN
```
Isi `YT_DLP_IMPERSONATE=chrome-131` di `linadigital.env` (edit di server, jangan kirim isinya
ke chat), `chmod 600 linadigital.env`, `git pull --ff-only origin main`, `npm test`,
lalu restart penuh **satu** instance (`npm start` / service panel).

### Tes yang lulus
`npm test` di branch ini: **163 tes (root) + 125 tes (bot workspace) = 288, 0 gagal.**
Belum termasuk bukti unduhan TikTok nyata di server — itu baru terbukti setelah curl_cffi
terpasang dan `yt-dlp -F` lolos.

### Status fitur lain di batch ini
- **Foto anime owner-only: terbukti jalan di server** (screenshot 10:48 — `/anime` mengirim
  foto + kredit artist/pixiv + baris "Foto anime terkirim (0.2 MB, ≤1280 px)").
- **Tier membership**: nilai default terkunci (Noob Rp500/5%, Human Rp1.000/8%, Pro Rp2.000/16%,
  Sakti Rp5.000/28%, 30 hari). "Off the Kings" harganya Rp8.000, **persen diskon belum
  dikonfirmasi** → tetap nonaktif supaya tidak ngarang.
