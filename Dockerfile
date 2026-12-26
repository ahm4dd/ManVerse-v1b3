FROM node:22-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY shared ./shared
COPY packages ./packages
COPY api ./api
COPY app ./app

RUN pnpm install --frozen-lockfile && pnpm --dir app build

FROM node:22-slim AS runtime

ENV NODE_ENV=production
ENV PORT=3001
ENV MANVERSE_API_HOST=0.0.0.0
ENV MANVERSE_SERVE_UI=true
ENV MANVERSE_UI_DIR=/app/app/dist
ENV MANVERSE_DATA_DIR=/data
ENV MANVERSE_CONFIG_DIR=/data/config
ENV MANVERSE_CACHE_DIR=/data/cache
ENV MANVERSE_LOG_DIR=/data/logs
ENV MANVERSE_DOWNLOAD_PATH=/data/downloads
ENV MANVERSE_DB_PATH=/data/data.db

# MangaFire renders in the browser, so the server needs one.
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/*

RUN groupadd --system manverse \
  && useradd --system --gid manverse --home /data --shell /usr/sbin/nologin manverse \
  && mkdir -p /data/config /data/cache /data/logs /data/downloads \
  && chown -R manverse:manverse /data

WORKDIR /app

COPY --from=builder --chown=manverse:manverse /app/package.json /app/pnpm-workspace.yaml /app/tsconfig.json ./
COPY --from=builder --chown=manverse:manverse /app/node_modules ./node_modules
COPY --from=builder --chown=manverse:manverse /app/shared ./shared
COPY --from=builder --chown=manverse:manverse /app/packages ./packages
COPY --from=builder --chown=manverse:manverse /app/api ./api
COPY --from=builder --chown=manverse:manverse /app/app/dist ./app/dist

VOLUME ["/data"]
EXPOSE 3001

USER manverse

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "api/src/server.ts"]
