#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN_DIR="$ROOT/tools/bin"
PY_DIR="$ROOT/tools/python"
WRAPPER="$BIN_DIR/yt-dlp"

usage() {
  cat <<'EOF'
Toko Digital Lina media tools
  bash install-tools.sh --check    Cek Node.js, Python, yt-dlp, ffmpeg
  bash install-tools.sh --install  Pasang yt-dlp ringan ke folder tools/ (tanpa root)
  bash install-tools.sh --system   Pasang ffmpeg + Python lewat apt (butuh root), lalu yt-dlp

Pterodactyl Universal sering tidak memberi akses root. Gunakan --install dulu;
ffmpeg harus tersedia dari egg/image server atau dipasang admin hosting.
EOF
}

check() {
  local failed=0 ytdlp_cmd=
  if command -v node >/dev/null 2>&1; then
    local node_major; node_major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
    if [ "$node_major" -ge 22 ]; then printf 'OK   Node.js %s\n' "$(node --version)"; else echo 'MISS Node.js 22+ (dibutuhkan untuk ekstraksi YouTube modern)'; failed=1; fi
  else echo 'MISS Node.js 22+'; failed=1; fi
  if command -v python3 >/dev/null 2>&1; then printf 'OK   Python %s\n' "$(python3 --version 2>&1)"; else echo 'MISS Python 3 (dibutuhkan yt-dlp lokal)'; failed=1; fi
  if [ -x "$WRAPPER" ]; then ytdlp_cmd="$WRAPPER"; printf 'OK   yt-dlp lokal %s\n' "$("$WRAPPER" --version 2>/dev/null || echo 'wrapper ada, cek gagal')";
  elif command -v yt-dlp >/dev/null 2>&1; then ytdlp_cmd="$(command -v yt-dlp)"; printf 'OK   yt-dlp %s\n' "$(yt-dlp --version 2>/dev/null || echo 'tersedia')";
  else echo 'MISS yt-dlp'; failed=1; fi
  if [ -n "$ytdlp_cmd" ]; then
    if "$ytdlp_cmd" --help 2>/dev/null | grep -q -- '--js-runtimes'; then echo 'OK   yt-dlp mendukung JS runtime eksternal'; else echo 'MISS yt-dlp terlalu lama: perbarui dengan bash install-tools.sh --install'; failed=1; fi
    if PYTHONPATH="$PY_DIR${PYTHONPATH:+:$PYTHONPATH}" python3 -c 'from importlib.metadata import distribution; distribution("yt-dlp-ejs")' >/dev/null 2>&1; then echo 'OK   komponen ekstraksi yt-dlp-ejs'; else echo 'MISS yt-dlp-ejs: pasang dengan bash install-tools.sh --install'; failed=1; fi
  fi
  if command -v ffmpeg >/dev/null 2>&1; then printf 'OK   ffmpeg %s\n' "$(ffmpeg -version 2>&1 | head -n 1)";
  elif [ -n "${FFMPEG_PATH:-}" ] && [ -x "$FFMPEG_PATH" ]; then printf 'OK   ffmpeg %s\n' "$("$FFMPEG_PATH" -version 2>&1 | head -n 1)";
  else echo 'MISS ffmpeg: MP3 dan gabung audio/video belum bisa dipakai'; failed=1; fi
  return "$failed"
}

install_ytdlp() {
  command -v python3 >/dev/null 2>&1 || { echo 'Python 3 belum tersedia. Pilih egg Node yang menyertakan python3.' >&2; return 1; }
  python3 -m pip --version >/dev/null 2>&1 || {
    echo 'pip Python belum tersedia. Minta host menyediakan python3-pip atau gunakan egg yang sudah berisi yt-dlp.' >&2
    return 1
  }
  mkdir -p "$BIN_DIR" "$PY_DIR"
  python3 -m pip install --disable-pip-version-check --no-warn-script-location --upgrade --target "$PY_DIR" 'yt-dlp[default]'
  cat > "$WRAPPER" <<'EOF'
#!/usr/bin/env sh
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
PYTHONPATH="$ROOT/tools/python${PYTHONPATH:+:$PYTHONPATH}"
export PYTHONPATH
exec python3 -m yt_dlp "$@"
EOF
  chmod 0755 "$WRAPPER"
  "$WRAPPER" --version
  echo 'yt-dlp terpasang lokal di tools/. Aplikasi menambahkan tools/bin ke PATH saat startup.'
}

install_system() {
  [ "$(id -u)" -eq 0 ] || { echo '--system butuh root; Pterodactyl biasanya tidak memberi akses ini.' >&2; return 1; }
  command -v apt-get >/dev/null 2>&1 || { echo 'Installer sistem ini hanya untuk Debian/Ubuntu dengan apt-get.' >&2; return 1; }
  echo 'Catatan: ffmpeg menambah ukuran image dan pemakaian disk. Pastikan disk server cukup.'
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg python3 python3-pip
  install_ytdlp
}

cd "$ROOT"
case "${1:---check}" in
  --check) check ;;
  --install) install_ytdlp; echo; check || true ;;
  --system) install_system; echo; check || true ;;
  -h|--help) usage ;;
  *) usage >&2; exit 2 ;;
esac
