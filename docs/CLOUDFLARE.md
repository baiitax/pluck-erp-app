# Deploying Pluck ERP on Cloudflare

Status: **containers chosen and wired**. The Node build runs unchanged inside a
Cloudflare Container; a small Worker routes traffic to it. Neon stays the database.
Vercel remains live as the fallback until the Worker hostname takes over.

---

## 1. The build error that started this

Your Cloudflare **Pages** build died at:

```
PrismaConfigEnvError: Cannot resolve environment variable: DATABASE_URL
Failed: error occurred while running build command
```

`prisma.config.ts` called `env('DATABASE_URL')`, which throws when the variable is
missing. `prisma generate` only reads the schema and never connects, so a build
box without credentials should not need a database. Fixed in `c772535`:

```ts
datasourceUrl = PLUCK_DATABASE_URL?.trim() || DATABASE_URL?.trim()
// `datasource` is only set when a URL exists
```

Verified with `env -u DATABASE_URL npx prisma generate` — succeeds.

**Pages was also the wrong product.** It has no Node server runtime, so Next 16 +
server actions + Prisma cannot run there at all. That is why the build was chased
to Workers and then to Containers, not repaired on Pages.

---

## 2. Why containers, not Workers

Workers with `@opennextjs/cloudflare` builds this app — the bundle is 15,384 KiB
raw / 3,862 KiB gzip, so Workers Paid. But the runtime stops on Prisma 7's query
compiler: it is WebAssembly, and workerd refuses to compile WASM from bytes
(`Wasm code generation disallowed by embedder`). The `workerd` Prisma runtime
imports it as a static module instead, and then Next cannot bundle it — `?module`
is a Wrangler convention:

| Attempt | Result |
| --- | --- |
| Prisma default runtime in workerd | `/login` 200, every DB route 503, `Wasm code generation disallowed by embedder` |
| Prisma `runtime = "workerd"` + `CompiledWasm` rule, `next build` (Turbopack) | build hangs at "Creating an optimized production build", killed at 28 min |
| same, `next build --webpack` | server worker `SIGKILL` (out of memory) at 5 min |

Cloudflare Containers sidesteps all of it: the container is an ordinary
`linux/amd64` machine running `node server.js`, which is exactly what Vercel runs
today and what was verified locally below. Nothing about the app, the schema, the
migrations or the Neon connection changes.

---

## 3. Architecture

```
browser
   │  https://pluck-erp.<account>.workers.dev
   ▼
Worker  cf/worker.ts            routing + lifecycle only, ~3 KiB
   │  Durable Object "pluck-erp" (one named instance)
   ▼
Container  ./Dockerfile         Next.js standalone server on :3000
   │  TLS, outbound internet enabled
   ▼
Neon Postgres (ep-ancient-fire-bdf5q9kn-pooler, neondb)
```

One named instance (`idFromName('pluck-erp')`) means a signed-in session always
lands on the same process, so in-memory state and cookies behave exactly as they
do on Vercel. The Durable Object suspends the container after 15 minutes without
traffic (`INACTIVITY_TIMEOUT_MS`) and boots it on the next request.

| File | Role |
| --- | --- |
| `cf/worker.ts` | Durable Object `PluckApp`: starts the container, waits for `/login`, forwards requests, passes secrets as env vars, logs container exits |
| `Dockerfile` | 3 stages (deps → build → runtime), runs as uid 1001, `HEALTHCHECK` on `/login` |
| `.dockerignore` | keeps `node_modules`, `.next`, `.env*`, `.dev.vars*` out of the image |
| `next.config.ts` | `output: 'standalone'` + `outputFileTracingIncludes` for the generated Prisma client |
| `wrangler.jsonc` | Worker + `containers[]` + Durable Object binding/export |
| `.github/workflows/deploy-cloudflare.yml` | manual deploy job (typecheck, tests, `wrangler deploy`, smoke test) |

---

## 4. Deploy runbook

Prerequisites: Workers **Paid** plan (Containers is a paid product), Docker running
wherever you deploy from, Node 22 for Wrangler.

```bash
# 1. once, on this machine
npx wrangler login

# 2. secrets — set once, on the Worker; cf/worker.ts hands them to the container
npx wrangler secret put PLUCK_DATABASE_URL   # Neon POOLED string (…-pooler.…/neondb?sslmode=require)
npx wrangler secret put DIRECT_DATABASE_URL  # Neon direct string, used by migrations/cron
npx wrangler secret put AUTH_SECRET          # openssl rand -base64 48
npx wrangler secret put CRON_SECRET          # optional, protects /api/cron/*

# 3. build the image and deploy
npm run cf:deploy            # wrangler deploy — builds ./Dockerfile with Docker

# 4. prove it, not assume it
curl -s https://pluck-erp.<account>.workers.dev/api/health/db   # {"ok":true,…}
curl -s -o /dev/null -w '%{http_code}\n' https://pluck-erp.<account>.workers.dev/login   # 200
npx wrangler tail            # live Worker + container logs
npx wrangler containers list
```

First request after a deploy (or after 15 idle minutes) is slow — the image has to
boot. Everything after that is normal page latency.

### CI

`.github/workflows/deploy-cloudflare.yml` is `workflow_dispatch` only: run it from
the Actions tab, type `deploy` in the confirm box. It needs:

- secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
- optional repository variable `PLUCK_WORKER_URL`, used for the post-deploy smoke test

Add a `push:` trigger once the Worker is the address people actually use; until
then Vercel stays the production deploy and a push should not hit both.

---

## 5. What was verified, and where

The image payload is `.next/standalone` — the same artifact the container runs. It
was built and run locally against the production Neon database:

```
npm run build && node .next/standalone/server.js
GET /login            200  39,767 bytes
GET /api/health/db    200  {"ok":true,"latencyMs":58,"attempts":1}
GET /dashboard        307  (auth guard, redirects to /login)

signed in as the verify bot (DIRECTOR):
/                       200  control centre
/dashboard/executive    200  8,633 chars of real figures
5 concurrent loads of the executive dashboard: all 200 in 11–13 s
```

The bot was deactivated immediately afterwards (`scripts/verify-bot.ts off`); no
data was written.

What is **not** verified here: the container image itself has never been built —
this sandbox has no Docker daemon. `wrangler deploy --dry-run` validates the
Worker bundle and bindings (3.27 KiB, `PluckApp` Durable Object, container listed),
and the same config with a prebuilt-image reference passes. The first real
`npm run cf:deploy` is therefore the moment to watch `wrangler tail` and
`/api/health/db`.

---

## 6. Operations notes

- **Secrets are read at container start.** Rotating one needs a container restart
  (`npx wrangler containers list`, or deploy again) before the app sees it.
- **One instance.** `max_instances` is not set: a single instance keeps sessions
  simple. If throughput ever demands more, they must be added behind sticky
  routing (one Durable Object name per user), not round-robin.
- **Cold start** after 15 idle minutes is a few seconds; raise
  `INACTIVITY_TIMEOUT_MS` in `cf/worker.ts` during working hours if it annoys
  anyone.
- **Instance size** is `standard-1` in `cf/worker.ts`. The app is memory-hungry
  only during `next build` (in the image, not at runtime).
- **Cron**: `/api/cron/keepalive` and `/api/cron/warm` still work — a Worker
  request wakes the container. `vercel.json`'s cron stays with Vercel while it is
  live; add a Cloudflare Cron Trigger later if Vercel is retired.
- **Rollback**: nothing to undo. Vercel keeps deploying from `main`; delete the
  Worker with `npx wrangler delete` if the experiment is dropped.

## 7. Still open, deliberately

- `docs/` and `tests/` stay out of the image (`.dockerignore`) — no cost, but the
  build stage cannot run repo scripts like the ETL.
- Documents are generated and printed by the app, so filing a PDF straight to
  Cloudflare R2 is a possible next step (share links then stop depending on the
  Worker being awake).
- `src/proxy.ts` runs as ordinary Node middleware in the container — the
  "experimental Node middleware on the Workers adapter" limitation no longer
  applies to anything we run.
