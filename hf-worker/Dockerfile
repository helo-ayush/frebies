FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Hugging Face runs Docker Spaces as uid 1000. The node image's "node" user is uid 1000, so the app,
# its HOME and its node_modules all belong to it and nothing runs as root.
ENV HOME=/home/node \
    NODE_ENV=production \
    PORT=7860 \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    NPM_CONFIG_UPDATE_NOTIFIER=false
RUN mkdir -p /home/node/app && chown 1000:1000 /home/node/app
USER 1000
WORKDIR /home/node/app

# Exact versions from the committed lockfile; dev tools (typescript, @types/node) are left out.
COPY --chown=1000:1000 package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --chown=1000:1000 . .

EXPOSE 7860

# tsx runs server.ts directly and passes SIGTERM on to it.
CMD ["./node_modules/.bin/tsx", "server.ts"]
