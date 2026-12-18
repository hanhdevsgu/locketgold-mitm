FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json locketgold.mjs ./
COPY locketgold-data/ca.crt.pem ./locketgold-data/ca.crt.pem
COPY locketgold-data/assets ./locketgold-data/assets

ENV LOCKETGOLD_DATA=/app/locketgold-data
ENV FFMPEG=/usr/bin/ffmpeg

EXPOSE 443 8787 10000

CMD ["sh", "-c", "exec node locketgold.mjs --tls-port ${TLS_PORT:-443} --web-port ${PORT:-8787}"]
