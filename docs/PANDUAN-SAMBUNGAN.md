# Sambungkan token bot titipan (alur buyer -> bayar -> kirim token -> jalan)

Dokumen ini menjelaskan modul `telegram/bot-titipan-auth.js`, cara menempelkannya ke
handler **Sambungkan** di `telegram/agent.js` (batch 4), dan cara menerapkan update di
server produksi (Tokoptero, `~/toko-bot`, RAM 1 GB, Node 22).

## 1. Masalah yang diperbaiki

Pesan lama: `Gagal menyimpan token. Pastikan kamu owner/authorized.`

| # | Penyebab | Perbaikan |
|---|----------|-----------|
| 1 | Perbandingan id Telegram rawan beda tipe (`msg.from.id` number vs `OWNER_CHAT_ID` string dari `linadigital.env`, spasi, atau nilai bukan angka) | `normalizeId()` + `isOwner()` selalu membandingkan sebagai string angka, sudah di-trim, dan menolak nilai bukan angka. `OWNER_CHAT_IDS` (koma) ikut didukung. |
| 2 | Izin "Sambungkan" hanya disimpan di memori proses, jadi hilang saat server restart dan buyer dianggap tidak berhak | Izin ditulis ke `data/titipan/approvals.json` (0600, atomic + file lock). Proses baru tetap melihat izin selama belum kedaluwarsa. |
| 3 | Gerbang hanya membuka jalan untuk owner, padahal buyer harus bisa menyambungkan bot miliknya sendiri | `bolehSambungkan()` memisahkan peran: `owner` bebas sambung bot apa pun; `buyer` hanya bot yang sudah dipesan/atas namanya. |

Pesan ke buyer tidak lagi menyebut "owner/authorized". Error mentah (HTTP Telegram, path,
sebab) hanya dikirim ke owner, sesuai kebijakan batch 4 poin J. Token mentah tidak pernah
masuk git, log, registry, audit, atau chat: token hanya ada di `data/titipan/bots/<slug>.json`
(mode 0600; `data/` sudah di `.gitignore`).

## 2. API singkat

```js
import {
  isOwner, normalizeId, jelaskanOwnerEnv,          // gerbang & diagnostik id
  beriIzinSambungkan, adaIzinSambungkan, cabutIzinSambungkan,
  bolehSambungkan, pesanTolakSambungkan,            // gerbang alur Sambungkan
  simpanTokenTitipan, bacaTokenTitipan, bacaBotTitipan, daftarBotTitipan,
  ubahStatusBotTitipan, tandaiGagalTitipan, hapusBotTitipan,
  bacaKapasitasTitipan, simpanKapasitasTitipan, bacaAuditTitipan,
  redactSecrets, labelToken, titipanRoot,
} from './bot-titipan-auth.js';
```

| Fungsi | Kegunaan |
|--------|----------|
| `beriIzinSambungkan({ actor, userId, slug, orderId, ttlMs })` | Buka izin buyer untuk 1 slug. Panggil saat buyer menekan "Yes?" / pesanan lunas. `actor` harus buyer itu sendiri atau owner. |
| `bolehSambungkan({ env, actor, slug })` | Jawab `{ allowed, role, alasan, pesanBuyer, detailOwner }`. Alasan: `owner`, `izin_disk`, `pemilik_terdaftar`, `belum_ada_izin`, `bukan_bot_anda`. |
| `simpanTokenTitipan({ actor, slug, name, token, buyerId, orderId, spec })` | Simpan token ke vault + entri registry. Melempar `TITIPAN_TOKEN_FORMAT`, `TITIPAN_SLUG_INVALID`, `TITIPAN_FORBIDDEN`, `TITIPAN_KAPASITAS_SERVER`, `TITIPAN_KAPASITAS_USER`. |
| `pesanTolakSambungkan({ izin, actor, env, error })` | Teks aman untuk chat: owner dapat detail teknis, buyer hanya instruksi bersih. |
| `bacaTokenTitipan(slug)` / `daftarBotTitipan()` | Dipakai supervisor untuk menjalankan bot. |
| `ubahStatusBotTitipan` / `hapusBotTitipan` | `aktif` / `jeda` / `cabut` (dan hapus bersih per slug, tanpa menyentuh bot lain). |

Env yang dibaca: `OWNER_CHAT_ID` (wajib, angka), `OWNER_CHAT_IDS`, `OWNER_ID` (cadangan),
`TITIPAN_DATA_DIR` (bawaan `data/titipan`), `TITIPAN_TTL_MS` (bawaan 7 hari),
`TITIPAN_MAX_BOTS` (bawaan 2), `TITIPAN_MAX_PER_USER` (bawaan 1), `TITIPAN_ENTRY_SCRIPT`,
`TITIPAN_STORE_MODE`.

## 3. Tempel ke handler batch 4 (`telegram/agent.js`)

Batch 4 ada di working copy server dan belum masuk repo ini, jadi perubahan dilakukan di
file handler milikmu, bukan di file yang sudah ke-commit. Tiga titik:

```js
// (a) di bagian import, paling atas telegram/agent.js
import {
  beriIzinSambungkan, bolehSambungkan, pesanTolakSambungkan, simpanTokenTitipan,
  isOwner, normalisasiSlug, auditTitipan,
} from './bot-titipan-auth.js';

// (b) di langkah "Yes?" / setelah pembayaran terverifikasi, sebelum buyer kirim token
const slug = normalisasiSlug(namaBotDipilih);
await beriIzinSambungkan({ actor: msg.from.id, userId: msg.from.id, slug, orderId });

// (c) di handler tombol "Sambungkan": ganti gerbang lama + simpan token
const slug = normalisasiSlug(state?.botNama || state?.slug);
const izin = await bolehSambungkan({ env, actor: msg.from, slug });
if (!izin.allowed) {
  await sendText(chatId, pesanTolakSambungkan({ izin, actor: msg.from.id, env }));
  await auditTitipan({ actor: msg.from.id, action: 'sambungkan-ditolak', slug, ok: false, detail: izin.detailOwner });
  return;
}
try {
  const hasil = await simpanTokenTitipan({
    actor: msg.from.id, slug, name: state?.botNama, token: tokenDikirim,
    buyerId: msg.from.id, orderId: state?.orderId, spec: state?.spek,
  });
  await sendText(chatId, `Bot ${hasil.bot.name} tersambung (${hasil.bot.tokenLabel}). Koneksi aktif setelah supervisor memuat ulang.`);
} catch (error) {
  await sendText(chatId, pesanTolakSambungkan({ izin, actor: msg.from.id, env, error }));
  await auditTitipan({ actor: msg.from.id, action: 'token-gagal', slug, ok: false, detail: error?.message });
}
```

`pesanTolakSambungkan` mengembalikan SATU teks: untuk buyer hanya instruksi bersih, untuk
owner ditambah blok "kamu owner, ini detail teknis". Kalau kamu mau memisahkan pesannya,
ambil bagian pertama: `pesanTolakSambungkan({ ... }).split('\n\n')[0]`, lalu kirim
`izin.detailOwner` (sudah diredaksi dari token) ke `OWNER_CHAT_ID` secara terpisah.
`simpanTokenTitipan` mengembalikan `{ ok, slug, baru, role, bot, tokenFile }`; error-nya
berupa `error.code` (`TITIPAN_TOKEN_FORMAT`, `TITIPAN_SLUG_INVALID`, `TITIPAN_ID_INVALID`,
`TITIPAN_FORBIDDEN`, `TITIPAN_KAPASITAS_USER`, `TITIPAN_KAPASITAS_SERVER`).

## 4. Jalankan bot titipan lewat supervisor

`scripts/run-titipan.js` membaca `data/titipan/registry.json`, lalu men-spawn satu poller
per bot aktif lewat `scripts/service-supervisor.js` yang sudah ada. Token diberikan sebagai
env ke child process saja, tidak dicetak. Pengaman:

- bot berstatus `jeda`/`cabut` atau tanpa token dilewati;
- token yang sama dengan token bot toko ditolak (mencegah 409 double-polling);
- entry per bot (`entry` di registry) atau `TITIPAN_ENTRY_SCRIPT`, bawaan
  `telegram/store-poller.js`; jalur absolut / keluar repo ditolak.

Tambahkan service ke `scripts/service-config.js` (`enabledServices`):

```js
services.push(['bot-titipan', 'scripts/run-titipan.js']);
```

Kalau service ini belum kamu aktifkan, bot titipan tetap tersimpan aman tapi belum jalan.
Tambah 1 baris itu hanya kalau RAM cukup: tiap poller tambahan ± 60-90 MB, jadi di server
1 GB tahan untuk 1-2 bot titipan di luar bot toko + website. Kapasitas juga dibatasi
`TITIPAN_MAX_BOTS` (bawaan 2) dan `TITIPAN_MAX_PER_USER` (bawaan 1).

## 5. Terapkan update di server (Termux di HP Infinix)

### Jalur 1 - sudah ke-push ke `origin/main` (disarankan)

```bash
cd ~/toko-bot
git fetch origin
git log --oneline origin/main..HEAD        # HARUS kosong; kalau ada isi, berhenti
git stash push package-lock.json
git pull --ff-only origin main
git stash pop
npm install --no-audit --no-fund
npm test
node scripts/diagnose-toko.js
node scripts/cek-sambungkan.js --kode
```

Lalu **restart penuh** (bukan reload): tombol **Restart** di panel Tokoptero, atau
`pm2 restart toko-bot --update-env` kalau pakai pm2, atau hentikan `npm start`
(Ctrl-C) lalu jalankan `npm start` lagi. Reload tidak memuat ulang `linadigital.env`
dan tidak me-restart anak supervisor, jadi bot titipan tetap memakai kode lama.

### Jalur 2 - kalau push terkendala izin (pasang manual 4 file)

Ambil file ini dari repo/ZIP update, taruh di path yang sama:

- `telegram/bot-titipan-auth.js`
- `telegram/bot-titipan-auth.test.js`
- `scripts/cek-sambungkan.js`
- `scripts/run-titipan.js` + `scripts/run-titipan.test.js`
- `docs/PANDUAN-SAMBUNGAN.md`

Ke HP lewat Termux (contoh, dari folder unduhan), lalu salin:

```bash
mkdir -p ~/patch-titipan && cd ~/patch-titipan
cp -v ~/storage/downloads/bot-titipan-auth.js ~/toko-bot/telegram/
cp -v ~/storage/downloads/cek-sambungkan.js ~/toko-bot/scripts/
cp -v ~/storage/downloads/run-titipan.js ~/toko-bot/scripts/
cd ~/toko-bot
node --check telegram/bot-titipan-auth.js && node --check scripts/cek-sambungkan.js
node --test telegram/bot-titipan-auth.test.js scripts/run-titipan.test.js
npm test
```

File handler (`telegram/agent.js`) tetap diedit manual mengikuti bagian 3, karena batch 4
belum ada di repo. Setelah itu `chmod 600 linadigital.env` (cek dulu dengan
`ls -l linadigital.env`) dan restart penuh seperti di Jalur 1.

## 6. Verifikasi setelah pasang

1. Dari akun owner (`@AccountStoreID_bot`): `.menu` / perintah apa pun masih normal, lalu
   coba Sambungkan ke bot mana pun tanpa izin tertulis - harus diterima (peran `owner`).
2. Dari akun buyer: selesaikan pembayaran -> "Yes?" -> kirim nama + token -> tombol
   **Sambungkan**. Harus muncul "Bot ... tersambung", bukan pesan owner/authorized.
3. Cek di server (aman, tanpa token):
   ```bash
   node scripts/cek-sambungkan.js --kode
   ls -l data/titipan data/titipan/bots
   ```
   registry/audit harus bersih dari token; file token ber-mode `600`.
4. Restart sekali lagi, lalu suruh buyer menekan Sambungkan untuk bot yang sama:
   harus **tetap diterima** (bukti izin tidak hilang saat restart).
5. `node scripts/diagnose-toko.js` tetap hijau dan hanya ada satu polling-loop per token
   (dua bot dengan token sama akan ditolak `run-titipan.js`).

## 7. Batasan yang perlu diketahui

- Kode handler "Sambungkan" batch 4 (commit lokal `6ff95e4`) belum ada di `origin/main`,
  jadi bagian 3 masih harus ditempel manual; modul ini sengaja tidak menimpa
  `telegram/store-state.js` supaya tidak konflik dengan working copy kamu.
- Bot titipan berhenti otomatis kalau `SERVICE_RESTART` dimatikan atau supervisor
  menyerah setelah `SERVICE_RESTART_MAX`; sebab kegagalan tercatat di `lastError`
  (sudah diredaksi) dan di audit, bukan sebagai token penuh.
- Menghapus bot titipan hanya menghapus folder/slug itu: token file + entri registry +
  izin slug tersebut. Tidak ada perintah yang menghapus `data/` keseluruhan.
