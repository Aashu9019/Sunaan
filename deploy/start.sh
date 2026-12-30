#!/bin/sh
# YouTube changes often and an old yt-dlp simply stops working, so update it daily.
# Each song starts a fresh yt-dlp, so nothing needs a restart.
(
  while :; do
    /opt/yt/bin/pip install -q -U "yt-dlp[default]" || echo "yt-dlp update failed, trying again tomorrow"
    sleep 86400
  done
) &
cd /srv/server && exec node index.js
