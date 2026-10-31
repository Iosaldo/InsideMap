# InsightOS backend.
#
# Multi-stage so the runtime image carries neither the toolchain nor the source.
# The API and the worker ship as the same image with different commands — they
# are the same application, and building them separately would let their
# dependencies drift.

# ── dependencies ────────────────────────────────────────────────────────────
FROM node:22.23.4-alpine AS deps
WORKDIR /app

# Copied alone so this layer is only invalidated when the dependency set
# changes, not on every source edit.
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

# ── build ───────────────────────────────────────────────────────────────────
FROM node:22.23.4-alpine AS build
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

RUN npx prisma generate && npm run build

# Drop dev dependencies before they are copied into the runtime image.
RUN npm prune --omit=dev

# ── runtime ─────────────────────────────────────────────────────────────────
FROM node:22.23.4-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production

# Signal handling: without an init process, PID 1 ignores SIGTERM by default and
# the container is killed rather than shut down, cutting in-flight requests and
# leaving stream messages unacknowledged.
RUN apk add --no-cache dumb-init

# Never run as root.
RUN addgroup -g 1001 -S nodejs && adduser -S insightos -u 1001 -G nodejs

COPY --from=build --chown=insightos:nodejs /app/node_modules ./node_modules
COPY --from=build --chown=insightos:nodejs /app/dist ./dist
COPY --from=build --chown=insightos:nodejs /app/prisma ./prisma
COPY --from=build --chown=insightos:nodejs /app/package.json ./package.json

USER insightos

EXPOSE 4000

# Liveness only — it must not depend on Postgres or Redis, or a brief database
# blip would restart every replica at once.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:4000/api/v1/health/live',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/main.js"]
