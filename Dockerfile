# syntax=docker/dockerfile:1

# Stage 1: Install production-only dependencies (cached separately from app source)
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# Stage 2: Minimal hardened runtime image (built-in node:sqlite, zero devDeps, non-root)
FROM node:24-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/app/data

RUN groupadd -g 1001 -r appgroup && \
    useradd -r -u 1001 -g appgroup -d /app -s /sbin/nologin appuser && \
    mkdir -p /app/data/uploads /app/data/screenshots /app/data/service_files && \
    chown -R appuser:appgroup /app

WORKDIR /app
COPY --from=deps --chown=appuser:appgroup /app/node_modules ./node_modules
COPY --chown=appuser:appgroup package.json ./
COPY --chown=appuser:appgroup src ./src
COPY --chown=appuser:appgroup public ./public
COPY --chown=appuser:appgroup private_views ./private_views

USER 1001:1001
VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
