# syntax=docker/dockerfile:1
# Multi-stage Dockerfile for BORIX (supports linux/arm/v7, linux/arm64, linux/amd64)
# Frontend builds natively on $BUILDPLATFORM (fast in CI, zero QEMU overhead for Vite/Tailwind),
# while runtime deps install cleanly for each target architecture.

# ------------------------------------------------------------------------------
# Stage 1: Base Runtime OS (per-arch isolated apt caches for multi-arch buildx)
# ------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS base

ARG TARGETARCH
ARG TARGETVARIANT

RUN rm -f /etc/apt/apt.conf.d/docker-clean && \
    echo 'Binary::apt::APT::Keep-Downloaded-Packages "true";' > /etc/apt/apt.conf.d/keep-cache
RUN --mount=type=cache,id=apt-cache-bookworm-${TARGETARCH}${TARGETVARIANT},target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lists-bookworm-${TARGETARCH}${TARGETVARIANT},target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
      mpv \
      alsa-utils \
      libpulse0 \
      pulseaudio-utils \
      ca-certificates

# ------------------------------------------------------------------------------
# Stage 2: Frontend Static Asset Build (runs natively on $BUILDPLATFORM)
# ------------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS frontend-builder

WORKDIR /app

ENV NODE_OPTIONS="--max-old-space-size=512"
ENV npm_config_maxsockets=2

COPY package.json package-lock.json* ./
RUN --mount=type=cache,id=npm-cache-borix-build,target=/root/.npm \
    if [ -f package-lock.json ]; then \
      npm ci --no-audit --no-fund --prefer-offline; \
    else \
      npm install --no-audit --no-fund --prefer-offline; \
    fi

# Copy only frontend build inputs so server/docs/compose edits never bust Vite cache
COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src

RUN npm run build

# ------------------------------------------------------------------------------
# Stage 3: Production Dependencies (target architecture)
# ------------------------------------------------------------------------------
FROM base AS prod-deps

ARG TARGETARCH
ARG TARGETVARIANT

WORKDIR /app

ENV NODE_OPTIONS="--max-old-space-size=512"
ENV npm_config_maxsockets=2

COPY package.json package-lock.json* ./
RUN --mount=type=cache,id=npm-cache-borix-prod-${TARGETARCH}${TARGETVARIANT},target=/root/.npm \
    if [ -f package-lock.json ]; then \
      npm ci --omit=dev --no-audit --no-fund --prefer-offline; \
    else \
      npm install --omit=dev --no-audit --no-fund --prefer-offline; \
    fi

# ------------------------------------------------------------------------------
# Stage 4: Lean Production Runtime
# ------------------------------------------------------------------------------
FROM base AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV BORIX_DATA_DIR=/app/data

COPY --from=prod-deps /app/package.json ./package.json
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=frontend-builder /app/dist ./dist
COPY server.ts ./server.ts
COPY server ./server
COPY src/shared ./src/shared

RUN mkdir -p /app/data

EXPOSE 3000

CMD ["./node_modules/.bin/tsx", "server.ts"]
