# Sunaan API for a VPS. Build from the repo root: docker build -f deploy/Dockerfile .
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates tini && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY server/package*.json server/
# yt-dlp comes from pip below, so skip the copy youtube-dl-exec would download.
RUN cd server && YOUTUBE_DL_SKIP_DOWNLOAD=true npm ci --omit=dev
COPY server/index.js server/
COPY downloads/Sunaan.apk downloads/
COPY deploy/start.sh /start.sh
RUN mkdir -p /data/songs /opt/yt && chown -R node:node /data /opt/yt && chmod +x /start.sh
USER node
# The plugin version must match the "pot" image in compose.yml.
RUN python3 -m venv /opt/yt && /opt/yt/bin/pip install --no-cache-dir "yt-dlp[default]" "bgutil-ytdlp-pot-provider==2.0.2"
ENV NODE_ENV=production PORT=4747 YTDLP_PATH=/opt/yt/bin/yt-dlp CACHE_DIR=/data/songs
ENTRYPOINT ["tini", "--", "/start.sh"]
