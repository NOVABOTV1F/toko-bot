# Panduan Downloader (Telegram + WhatsApp)

Bot: **Toko Digital Lina** (@AccountStoreID_bot untuk owner). Semua perintah di bawah sudah
ada di kode (`bot/src/download-flow.js`, `bot/src/local-downloader.js`, `telegram/agent.js`).

## 1. Perintah yang bisa dipakai

| Perintah | Hasil | Catatan |
| --- | --- | --- |
| `/play <tautan>` | **MP4 + MP3 + lirik `.lrc`** | YouTube / TikTok / X. Lirik dikirim kalau ketemu di LRCLIB. |
| `/tt <tautan>` | **MP4 + MP3 + lirik `.lrc`** | Sama seperti `/play` (dulu video `/tt` selalu dilewati, itu bug). |
| `/mp3 <tautan>` | MP3 (+lirik) | Durasi bebas sampai batas **80 MB**. Matikan lirik dengan `LYRICS_ON_MP3=off`. |
| `/lirik <judul> - <artis>` | file `.lrc` | Cari di LRCLIB (basis data lirik terbuka). |
| `/lirik <tautan>` | file `.lrc` | Judul/artis diambil dari sumber video. |
| `/lirik` + tempel lirik | file `.lrc` | Dibuatkan timestamp **ESTIMASI** (bagi rata sesuai durasi) dan dilabeli di dalam file. |
| `/cekdownloader` | laporan | yt-dlp/ffmpeg/ffprobe, `curl_cffi`, cookies, jalur aktif, NaZe on/off, sisa disk, host yang sedang jeda. |
| `/antrean` | laporan | Job aktif + yang mengantre + batasnya + perkiraan jeda proteksi. |
| `/riwayat`, `/hapus <no>`, `/hapussemua ya`, `/beresi` | file | Lihat & bersihkan file unduhan di server. |

Format perintah: `/play <tautan>` atau `/play <tautan> 720p`. Token kualitas boleh ditulis
`1080p 720p 480p 360p 240p 144p`, atau alias `hd` (720), `fhd` (1080), `sd` (480), `low` (240),
`hemat` (144). Angka yang tidak ada (mis. `260p`) dipetakan ke tinggi terdekat (240p) dan
dijelaskan ke user.

## 2. Kualitas & "kenapa tidak selalu 1080p"

Tangga otomatis: **1080p → 720p → 480p → 360p → 240p → 144p**. Bot menghitung perkiraan
ukuran dari durasi, lalu memilih tinggi Tertinggi yang masih muat di batas kirim bot
(Telegram 50 MB, target aman 47 MB). Contoh jujur:

- Shorts 40 detik → biasanya dapat **1080p**.
- Lagu 3–4 menit → biasanya **720p** (1080p-nya sekitar 90–110 MB, tidak akan terkirim).
- Video 25 menit → mentok di **144p** agar tetap sampai.
- Video 1 jam → **MP4 dilewati di awal** (bahkan 144p ≈ 93 MB > 47 MB) dan bot menyarankan
  `/mp3` (durasi bebas) atau jalur WhatsApp (batas longgar 180 MB).

Caption file dan `/riwayat` selalu menampilkan **judul · durasi · resolusi · ukuran**, jadi
kamu tahu apa yang akan datang sebelum menunggu.

## 3. Lirik (`.lrc`)

- Sumber: **LRCLIB** (`https://lrclib.net`, API lirik terbuka) — bukan scraping situs lirik.
  Ganti basis lewat `LRCLIB_BASE_URL`, timeout lewat `LRCLIB_TIMEOUT_MS`.
- Kalau yang ketemu hanya lirik polos, bot membuat timestamp **estimasi** (bagi rata dari
  durasi). File-nya diberi header `# Note: ESTIMASI`, jadi tidak pernah disamaratakan
  sebagai timestamp resmi.
- Lirik yang kamu tempel sendiri diperlakukan sama: kalau sudah ada `[mm:ss.xx]`-nya,
  dipakai apa adanya; kalau belum, dibuatkan estimasi. Tulis `durasi: 3:25` di baris pertama
  supaya pembagiannya pas.
- Short/klip yang bukan lagu (ngomong) wajar balas "judul lagu tidak diketahui" — itu jujur,
  bukan error.
- Pakai wajar untuk konten milikmu atau yang berhak kamu simpan; bot tidak dipakai untuk
  menyedot massal karya orang lain, dan tidak menembus DRM.

## 4. Soal error 403 dan "cuma bisa 1 lalu mati"

IP datacenter (termasuk server Tokoptero) dibatasi YouTube/TikTok: request pertama sering
lolos, berikutnya `HTTP 403`. Itu pemblokiran dari sisi sumber, bukan antrean yang rusak.
Yang bot lakukan sekarang:

- **Jeda proteksi per situs** (`bot/src/download-throttle.js`): setelah kena blokir, bot
  berhenti menembak ulang dan bilang perkiraan jadinya (`/antrean` menampilkan host yang
  sedang jeda). Reset saat bot restart — itu memang disengaja.
- **Retry terbatas** hanya untuk sebab yang masuk akal diulang (rate limit / jaringan),
  maksimal 3x dengan backoff. 403 tidak di-spam karena bikin blokir makin panjang.
- **Cookies (opsional, legal untuk konten milikmu/berizin)**: export `cookies.txt`
  (ekstensi "Get cookies.txt LOCALLY"), simpan sebagai `data/cookies.txt` (folder `data/`
  sudah di-ignore git), isi `YT_DLP_COOKIES_FILE=data/cookies.txt`, lalu `chmod 600`.
  Jangan pernah menaruh cookies di chat, log, atau git.
- **TikTok** butuh `curl_cffi` di environment python yang sama dengan yt-dlp.
- **NaZe tidak wajib**: kosongkan `NAZE_API_KEY` atau set `DOWNLOAD_ONLINE=off`; pesan error
  tidak akan lagi menyalahkan "online gagal".

Kalau tetap 403 setelah semua itu: jalankan tes manual di server (`yt-dlp -F "<tautan>"`) —
kalau manual juga gagal, sumber memang memblokir IP tersebut; solusinya cookies, IP
rumah/koneksi HP, atau durasi/kualitas yang lebih kecil.

## 5. Pasang / update di server (Tokoptero, Node 22, RAM 1 GB)

```bash
cd ~/toko-bot
cp -a data /backup-data-$(date +%F)        # 1) cadangkan data & riwayat, JANGAN dihapus
git pull                                    # 2) tarik perubahan (tanpa reset/force)
npm install                                 # 3) jangan `npm ci` di server produksi
npm test                                    # 4) harus hijau sebelum restart
pm2 restart toko-bot --update-env           # 5) restart penuh, env dibaca ulang
```

Kalau bot jalan manual: `Ctrl-C` lalu `bash start.sh` (satu instance polling saja — dua
instance bikin bot mati-hidup sendiri).

### Termux di HP (Infinix)

```bash
pkg update -y
pkg install -y python ffmpeg git nodejs-lts
bash scripts/install-termux-media.sh        # pasang yt-dlp + curl_cffi, cek --impersonate
python -m pip install -U 'yt-dlp[default]' curl_cffi   # kalau mau manual
yt-dlp --version && ffmpeg -version | head -1
```

Catatan Termux: `yt-dlp` harus satu environment dengan `curl_cffi`; kalau `pip` terhalang,
pakai `python -m pip install --user`. Cek `yt-dlp --impersonate list` — kalau kosong,
TikTok akan tetap 403.

## 6. Variabel lingkungan baru

Lihat `linadigital.env.example` untuk daftar lengkap + komentar:
`DOWNLOAD_ONLINE`, `VIDEO_MAX_HEIGHT`, `VIDEO_PRECHECK`, `YT_DLP_COOKIES_FILE`,
`YT_DLP_IMPERSONATE`, `DOWNLOAD_RETRY_ATTEMPTS`, `DOWNLOAD_RETRY_DELAY_MS`,
`DOWNLOAD_RETRY_KINDS`, `DOWNLOAD_COOLDOWN_MS`, `DOWNLOAD_COOLDOWN_WAIT_MS`,
`DOWNLOAD_PROGRESS_MSG`, `LRCLIB_BASE_URL`, `LRCLIB_TIMEOUT_MS`, `LYRICS_ON_MP3`,
`MEDIA_DELETE_AFTER_SEND`, `MEDIA_RETENTION_HOURS`, `MEDIA_TEMP_MAX_MINUTES`, `MEDIA_FRESH_GUARD_MINUTES`,
`MEDIA_AUTO_SWEEP`, `MEDIA_MIN_FREE_MB`, `DOWNLOAD_CLEANUP_EXTRA_DIRS` (lihat bagian 7).

## 7. Hemat disk: cleanup file downloader

**Kenapa cepat penuh.** Setiap `/play` / `/tt` menulis ke `data/downloads/`:
`yt-<uuid>/` (folder kerja yt-dlp: fragmen `.f###.m4a`, `.part`, hasil merge) dan
`outbox/<uuid>.mp4|mp3` (salinan besar untuk jalur `send_limit`). Folder kerja cuma
dihapus di `finally` — kalau proses kena SIGKILL/restart/OOM, direktori itu tinggal
selamanya. Salinan `outbox/` bahkan tidak pernah dihapus oleh pemelihara lama karena
ambang cleanup-nya 2,5 GiB, sementara disk server 4 GB. File yatim dari download yang
gagal 403 juga tetap berada di sana.

**Yang baru.** `bot/src/download-cleanup.js` menyapu dengan whitelist ketat:

| Aksi | Kapan | Enabling |
| --- | --- | --- |
| Hapus setelah kirim | langsung sesudah file sampai ke chat | `MEDIA_DELETE_AFTER_SEND=on` (default) |
| yatim `.part` / `.ytdl` / `yt-*` basi | umur > `MEDIA_TEMP_MAX_MINUTES` (30 menit) | otomatis |
| kadaluarsa | umur > `MEDIA_RETENTION_HOURS` (24 jam) | otomatis |
| desak disk | ruang bebas < `MEDIA_MIN_FREE_MB` (300 MB), tertua dulu | otomatis |
| sapuan setelah job | tiap akhir `/play`, `/tt`, `/mp3` | `MEDIA_AUTO_SWEEP=on` |

Folder yang boleh disentuh **hanya** `DOWNLOAD_ROOT_DIR` (bawaan `data/downloads`) dan
`MEDIA_CACHE_DIR` (bawaan `data/media`). Yang **tidak pernah** disentuh:
`data/telegram-store.json`, `data/telegram-store-settings.json`, `data/titipan/`,
`data/approvals.json`, sesi WhatsApp / `data/wa-auth*`, pairing, `linadigital.env`,
`data/cookies.txt`, `data/config.json`, source code. Symlink dilewati, traversal path
ditolak, dan root `data/` / repo root / home / `/` ditolak meski disetel lewat env.

**Perintah bot.**

```
/cekdisk          ruang bebas + pemakaian per folder + 5 file terbesar + kebijakan
/bersihin         dry-run: daftar file + total MB (belum ada yang dihapus)
/bersihin ya      eksekusi, laporkan nama file + MB sebelum/sesudah
/beresi           (lama) sapu file sisa dari riwayat
```

`/cekdownloader` juga menampilkan baris DISK dan kebijakan sapuan.

**Cek manual di Termux (read-only dulu, aman):**

```bash
cd ~/toko-bot
du -sh data data/downloads data/media 2>/dev/null      # lihat siapa paling rakus
find data/downloads -maxdepth 2 -type d -name 'yt-*'    # folder kerja yatim
find data/downloads -type f -mtime +1 \( -name '*.mp4' -o -name '*.mp3' \) -size +1M
find data/downloads -type f \( -name '*.part' -o -name '*.ytdl' \) -printf '%s %p\n' | sort -rn | head
# kalau terpaksa hapus manual, batasi di folder download saja:
find data/downloads -mindepth 1 -delete && find data/media -mindepth 1 -mtime +1 -delete
```

Jangan `rm -rf data/` — di situ ada saldo, titipan, approval, dan sesi WhatsApp.
Lebih baik pakai `/bersihin` supaya whitelist dijaga kode.
