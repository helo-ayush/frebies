FROM node:20-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY . .

ENV NODE_ENV=production
ENV PORT=7860
ENV FFMPEG_PATH=/usr/bin/ffmpeg

EXPOSE 7860

CMD ["npx", "tsx", "server.ts"]
