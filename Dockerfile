# Multi-stage Dockerfile for BORIX (supports linux/arm/v7, linux/arm64, linux/amd64)
# Compatible with Raspberry Pi 3B+, 4, 5, and Zero 2W (32-bit and 64-bit OS)

FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install

COPY . .
RUN npm run build

# ------------------------------------------------------------------------------
# Runtime Stage
# ------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    mpv \
    alsa-utils \
    libpulse0 \
    pulseaudio-utils \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV BORIX_DATA_DIR=/app/data

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/server ./server
COPY --from=builder /app/src/shared ./src/shared

RUN mkdir -p /app/data

EXPOSE 3000

CMD ["./node_modules/.bin/tsx", "server.ts"]
