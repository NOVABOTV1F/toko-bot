#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
pkg update -y
pkg install -y python ffmpeg
python -m pip install -U 'yt-dlp[default]'
command -v yt-dlp
command -v ffmpeg
printf '\nMedia tools installed. Set YT_DLP_PATH/FFMPEG_PATH only if they are not on PATH.\n'
