# syntax=docker/dockerfile:1
# Multi-stage Dockerfile for BORIX (supports linux/arm/v7, linux/arm64, linux/amd64)
# Optimized for Raspberry Pi 3B+, 4, 5, and Zero 2W (low-RAM & fast incremental rebuilds)

# ------------------------------------------------------------------------------
# Stage 1: Frontend Build (cached unless package.json or frontend source changes)
# ------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN --mount=type=cache,target=/root/.npm \
    if [ -f package-lock.json ]; then \
      npm ci --no-audit --no-fund; \
    else \
      npm install --no-audit --no-fund; \
    fi

# Copy only frontend build inputs so server/docs/compose edits never bust Vite cache
COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src

ENV NODE_OPTIONS="--max-old-space-size=1024"
RUN npm run build

# ------------------------------------------------------------------------------
# Stage 2: Minimal Backend Runtime Dependencies (only 6 small server packages)
# ------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS prod-deps

WORKDIR /app

COPY package.json package-lock.json* ./
RUN --mount=type=cache,target=/root/.npm \
    if [ -f package-lock.json ]; then \
      npm ci --omit=dev --no-audit --no-fund; \
    else \
      npm install --omit=dev --no-audit --no-fund; \
    fi

# ------------------------------------------------------------------------------
# Stage 3: Lean Production Runtime
# ------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

RUN rm -f /etc/apt/apt.conf.d/docker-clean && \
    echo 'Binary::apt::APT::Keep-Downloaded-Packages "true";' > /etc/apt/apt.conf.d/keep-cache
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
      mpv \
      alsa-utils \
      libpulse0 \
      pulseaudio-utils \
      ca-certificates

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV BORIX_DATA_DIR=/app/data

COPY --from=prod-deps /app/package.json ./package.json
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY server.ts ./server.ts
COPY server ./server
COPY src/shared ./src/shared

RUN mkdir -p /app/data

EXPOSE 3000

CMD ["./node_modules/.bin/tsx", "server.ts"]
