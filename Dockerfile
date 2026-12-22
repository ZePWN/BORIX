# syntax=docker/dockerfile:1
# Multi-stage Dockerfile for BORIX (supports linux/arm/v7, linux/arm64, linux/amd64)
# Strictly sequential stages + capped Node heap so low-RAM Raspberry Pis never OOM during build.

# ------------------------------------------------------------------------------
# Stage 1: Base Runtime OS (built first & cached; prevents apt + npm RAM overlap)
# ------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS base

RUN rm -f /etc/apt/apt.conf.d/docker-clean && \
    echo 'Binary::apt::APT::Keep-Downloaded-Packages "true";' > /etc/apt/apt.conf.d/keep-cache
RUN --mount=type=cache,id=apt-cache-bookworm,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lists-bookworm,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
      mpv \
      alsa-utils \
      libpulse0 \
      pulseaudio-utils \
      ca-certificates

# ------------------------------------------------------------------------------
# Stage 2: Frontend Build + Prune to Production Dependencies (runs after Stage 1)
# ------------------------------------------------------------------------------
FROM base AS builder

WORKDIR /app

ENV NODE_OPTIONS="--max-old-space-size=512"
ENV npm_config_maxsockets=2

COPY package.json package-lock.json* ./
RUN --mount=type=cache,id=npm-cache-borix,target=/root/.npm \
    if [ -f package-lock.json ]; then \
      npm ci --no-audit --no-fund --prefer-offline; \
    else \
      npm install --no-audit --no-fund --prefer-offline; \
    fi

# Copy only frontend build inputs so server/docs/compose edits never bust Vite cache
COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src

RUN npm run build && npm prune --omit=dev

# ------------------------------------------------------------------------------
# Stage 3: Lean Production Runtime (reuses cached base + pruned node_modules)
# ------------------------------------------------------------------------------
FROM base AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV BORIX_DATA_DIR=/app/data

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY server.ts ./server.ts
COPY server ./server
COPY src/shared ./src/shared

RUN mkdir -p /app/data

EXPOSE 3000

CMD ["./node_modules/.bin/tsx", "server.ts"]
