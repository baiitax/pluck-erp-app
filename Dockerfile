# syntax=docker/dockerfile:1
# Pluck Agro ERP — production image for Cloudflare Containers.
#
# This is the ordinary Node build. Nothing about the app changes inside the
# container: same Next.js server, same Prisma client, same Neon database. The
# Worker in cf/worker.ts only decides which container instance answers.

# ---- 1. dependencies -------------------------------------------------------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---- 2. build --------------------------------------------------------------
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# `npm run build` = prisma generate && next build. The generator needs no
# database: schema only. No secrets are baked into the image.
RUN npm run build

# ---- 3. runtime ------------------------------------------------------------
FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NEXT_TELEMETRY_DISABLED=1

RUN groupadd --system --gid 1001 nodejs \
  && useradd --system --uid 1001 --gid nodejs nextjs

# Static assets and the traced server bundle, exactly as `next build` laid them out.
COPY --from=build --chown=nextjs:nodejs /app/public ./public
COPY --from=build --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000

# The Durable Object polls /login until the server answers. Report unhealthy if
# the server stops responding at all (a database outage must not kill the app:
# /api/health/db already reports that separately).
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
