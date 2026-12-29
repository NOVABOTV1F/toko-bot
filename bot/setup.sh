#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  echo "Created root .env. Set OWNER_PASSWORD and the WhatsApp numbers before starting."
else
  echo "Using existing root .env; values are not displayed."
fi
npm install
npm test
printf '\nReady. Start website + bot with: npm start\n'
