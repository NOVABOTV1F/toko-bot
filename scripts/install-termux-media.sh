#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
pkg update -y
pkg install -y python ffmpeg
python -m pip install -U 'yt-dlp[default]' curl_cffi
command -v yt-dlp
command -v ffmpeg
printf '\nMedia tools installed. Set YT_DLP_PATH/FFMPEG_PATH only if they are not on PATH.\n'
printf 'Impersonation check (dipakai untuk TikTok/Shorts):\n'
yt-dlp --impersonate list 2>/dev/null | head -8 || echo 'curl_cffi belum kebaca; coba: python -m pip install -U curl_cffi'
printf '\nCookies (opsional, hanya untuk video milikmu/berizin): taruh cookies.txt di data/ lalu isi\n'
printf '  YT_DLP_COOKIES_FILE=data/cookies.txt   dan chmod 600 data/cookies.txt\n'
