#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
command -v node >/dev/null 2>&1 || { echo 'Node.js 22+ belum tersedia di egg.' >&2; exit 1; }
MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
[ "$MAJOR" -ge 22 ] || { echo "Perlu Node.js 22+, ditemukan $(node --version)." >&2; exit 1; }
command -v npm >/dev/null 2>&1 || { echo 'npm belum tersedia di egg.' >&2; exit 1; }
echo "Node $(node --version) terdeteksi. Menyiapkan config runtime..."
node scripts/prepare-runtime-env.js
echo 'Memasang dependency project...'
npm ci --no-audit --no-fund
echo 'Menjalankan tes source (tidak menghubungkan bot/API sungguhan)...'
npm test
echo
echo 'Setup dan tes selesai. Startup panel: npm start'
echo 'Tool media opsional: bash install-tools.sh --check'
