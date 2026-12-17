# syntax=docker/dockerfile:1.7
# Imagem do Finah: app (Next standalone), worker e migrate (seed fica fora da imagem de produção). O painel tem a dele.
# Multi-arch: docker buildx build --platform linux/amd64,linux/arm64 .
# (cada arquitetura compila no seu próprio estágio, sem binários nativos copiados entre plataformas)

ARG NODE_VERSION=24.21.0

FROM node:${NODE_VERSION}-alpine AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1
RUN apk add --no-cache libc6-compat && corepack enable
WORKDIR /app

# ── dependências (cache enquanto o lockfile não muda) ──
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

# ── build: Next standalone + dist/*.mjs (seed não entra na imagem de produção) ──
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build \
 && mkdir -p /app/dist-prod \
 && cp -a /app/dist/. /app/dist-prod/ \
 && rm -f /app/dist-prod/seed.mjs /app/dist-prod/seed.mjs.map

# ── painel (EDU-97): imagem própria, `--target admin`. Fica antes do `runner`, que é o estágio padrão (o último). ──
FROM base AS admin-build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build:admin

FROM node:${NODE_VERSION}-alpine AS admin
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    TZ=America/Sao_Paulo
RUN apk add --no-cache tzdata \
 && addgroup -S -g 1001 finah \
 && adduser -S -u 1001 -G finah finah
WORKDIR /app
# De root e sem escrita para o processo: o painel não grava nada em disco.
COPY --from=admin-build /app/admin/.next/standalone ./
COPY --from=admin-build /app/admin/.next/static ./admin/.next/static
USER finah
WORKDIR /app/admin
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/status >/dev/null || exit 1
CMD ["node", "start.mjs"]

# ── runtime ──
FROM node:${NODE_VERSION}-alpine AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    TZ=America/Sao_Paulo
RUN apk add --no-cache tzdata \
 && addgroup -S -g 1001 finah \
 && adduser -S -u 1001 -G finah finah \
 && mkdir -p /ops-status/worker /ops-status/backup \
 && chown finah:finah /ops-status/worker
# /ops-status: volume ops_status do Compose. Cada escritor tem a sua subpasta: /ops-status/worker (finah, heartbeat do
# worker) e /ops-status/backup (root, status do backup); a raiz é de root. Assim o worker não consegue plantar nada
# onde o backup (root) grava. O entrypoint do backup refaz donos e permissões a cada início.
WORKDIR /app

COPY --from=build --chown=finah:finah /app/.next/standalone ./
COPY --from=build --chown=finah:finah /app/.next/static ./.next/static
COPY --from=build --chown=finah:finah /app/public ./public
COPY --from=build --chown=finah:finah /app/dist-prod ./dist
COPY --from=build --chown=finah:finah /app/drizzle ./drizzle
COPY --from=build --chown=finah:finah /app/drizzle-central ./drizzle-central

USER finah
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1

# app (padrão) | worker: node dist/worker.mjs | migrate: dist/roles.mjs, dist/migrate.mjs e dist/central.mjs (docker-compose.yml)
CMD ["node", "server.js"]
