#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
[ "$MAJOR" -ge 22 ] || { echo 'Node.js 22+ wajib untuk start server.' >&2; exit 1; }
exec npm start
