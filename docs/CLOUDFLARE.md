# Deploying Pluck ERP on Cloudflare

Status: **SUPERSEDED by the OpenNext Workers migration (2026-12-26)**. The app now
runs as a Cloudflare Worker (`@opennextjs/cloudflare`, `nodejs_compat`) with
PostgreSQL reached through Hyperdrive (caching disabled), files in R2 and edge
security state in KV — see `docs/CLOUDFLARE_MIGRATION_RUNBOOK.md`. The rest of this
document is kept as the historical record of why the container architecture was
chosen first, and of the Prisma workerd-WASM failure mode to re-check after the
OpenNext cutover. The app-container Worker (`cf/worker.ts`) and root `Dockerfile`
were removed in that migration; the `pluck-documents` snapshot Worker and the
pg_dump backup container remain.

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

## 6. Cron triggers (replacing the Vercel cron)

Two crons, deliberately on different Workers so the cheap job never wakes the app:

| Trigger | Worker | What it does |
| --- | --- | --- |
| `0 3 * * *` | `pluck-erp` (app) | `scheduled()` forwards to `/api/cron/keepalive` with `CRON_SECRET` — same nightly job `vercel.json` runs today |
| `*/4 5-19 * * 1-6` | `pluck-documents` | one `SELECT 1` over Neon's HTTP driver: keeps the compute resident during WAT working hours for **zero container time** |

`vercel.json`'s cron stays while Vercel is live; delete it when it is retired.

## 7. Document snapshots (share links that do not need the container)

`pluck-documents` is a second, container-free Worker (R2 only, Workers Free is
enough) that stores and serves frozen document renders:

- `POST /_internal/documents` — archives a render (secret required), returns
  `https://…/d/<token>`;
- `GET /d/<token>` — serves the snapshot with `immutable` caching, `noindex`,
  zero scripts and a locked-down CSP;
- `GET /health` (bucket reachability), `GET /_internal/warm` (Neon ping);
- cron: the every-4-minute warm above.

Verified locally under `wrangler dev` with real Neon and emulated R2: `/health`
`{"ok":true}`, `/_internal/warm` `{"ok":true,"latencyMs":228}`, an archived
invoice fetched anonymously `200` (110 KB, no scripts, no external CSS), a bogus
token `404`.

## 8. Account findings from the live token (2026-12-16)

Checked against the Cloudflare API with the token supplied for this work:

| Finding | Detail |
| --- | --- |
| **Workers plan** | Free. `containers/applications` → *"Deploying containers requires the Workers Paid plan"*. **Nothing container-based can deploy until the plan is upgraded** (`dash.cloudflare.com` → Workers & Pages → Plans, $5/mo). |
| **R2** | `POST /r2/buckets` → `Authentication error` (code 10000) even though the token carries the *Super Administrator* role. This is the signature of R2 not being enabled on the account: enable it once at **R2 → Get started** (free tier: 10 GB). |
| **Existing scripts** | `hatsi360`, `mizan-app` and **`pluck-erp`** already exist on this account. The last name is what `npm run cf:deploy` will overwrite — check it before deploying. |
| **workers.dev subdomain** | `baiita`, so the URLs will be `pluck-erp.baiita.workers.dev` and `pluck-documents.baiita.workers.dev` (matches `PUBLIC_BASE_URL` in `cf/wrangler.documents.jsonc`). |
| **Token hygiene** | The token was pasted into chat; rotate it after the deploy. |

## 9. Operations notes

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
