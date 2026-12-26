# Pluck ERP — Cloudflare Migration Runbook

Supabase/Vercel → **Cloudflare Workers (OpenNext) + Hyperdrive + R2 + KV**,
with PostgreSQL semantics preserved 100% (row locks `SELECT … FOR UPDATE`,
PL/pgSQL triggers, `pgcrypto`, `btree_gist`, Decimal.js math). Nothing is
converted to SQLite/D1. `docs/CLOUDFLARE.md` keeps the earlier container
architecture's history, including the Prisma workerd-WASM failure (§6.1).

## 1. Target architecture

```
Browser ── Cloudflare zone (TLS, WAF, CF-Connecting-IP / cf-ray headers)
   │
   ▼
Worker "pluck-erp"  (.open-next/worker.js, nodejs_compat — wrangler.jsonc)
   ├─ ASSETS ............ static assets (public/, .next/static)
   ├─ HYPERDRIVE ........ pooled connectionString → managed PostgreSQL
   │                      (caching DISABLED — locks always read fresh state)
   ├─ ERP_STORAGE_BUCKET  R2 "pluck-erp-documents" — documents/attachments
   │                      (same bucket the pluck-documents Worker serves
   │                      public snapshot links /d/:token from)
   ├─ ERP_BACKUPS_BUCKET  R2 "pluck-erp-backups" — .dump.age + .sha256
   └─ ERP_SECURITY_KV ... KV mirrors: IP quarantine, counter reflections,
                          maintenance freeze (PostgreSQL authoritative)
   │
   ├─ pluck-documents Worker (cf/) — public snapshot links only
   ├─ pluck-backup Worker + Container (ops/) — pg_dump every 6h (Option A)
   └─ GitHub Actions twin (Option B) — identical backup.sh, zero container bill
```

Request-scoped Prisma (`src/lib/db.ts`): on Workers each request builds its
own `pg.Pool({ max: 1, idleTimeoutMillis: 5000, connectionTimeoutMillis: 10000 })`
over `env.HYPERDRIVE.connectionString`, wraps it in `PrismaPg`, caches it in a
WeakMap keyed by the OpenNext AsyncLocalStorage request context (never
`globalThis`), and ends it via `ctx.waitUntil(pool.end())` after 2s idle.
Node dev/Vitest/scripts keep the classic singleton pool. Call sites are
unchanged (`import { db } from '@/lib/db'`, or `prisma` from `@/lib/prisma`).

## 2. Provisioning (one-time)

```bash
wrangler login

# R2 buckets (pluck-erp-documents already exists for the documents Worker)
wrangler r2 bucket create pluck-erp-documents
wrangler r2 bucket create pluck-erp-backups

# KV namespace for edge-security state
wrangler kv namespace create ERP_SECURITY_KV
# → paste the printed id into wrangler.jsonc (ERP_SECURITY_KV)

# Hyperdrive — CACHING MUST BE DISABLED (deploy check enforces it live)
wrangler hyperdrive create pluck-postgres \
  --connection-string="$DIRECT_DATABASE_URL" --caching-disabled
wrangler hyperdrive list        # confirm caching disabled
# → paste the printed UUID into wrangler.jsonc (HYPERDRIVE)

# Secrets (never in wrangler.jsonc)
for s in AUTH_SECRET CRON_SECRET PLUCK_DATABASE_URL DIRECT_DATABASE_URL \
         DOCUMENTS_ARCHIVE_SECRET DB_SSL_CA; do wrangler secret put $s; done
# Optional: DB warm keepalive stays on GitHub Actions (db-keepalive.yml);
# Worker cron for the app itself is intentionally not declared (no-op
# scheduled handler would mislead). The backup Worker has its own 6h cron.

# Regenerate binding types after any wrangler.jsonc change (Node >= 22.19)
npm run cf:typegen
```

Rotate the database credential later with
`wrangler hyperdrive update <id> --origin-connection-string="$NEW_URL" --caching-disabled`
— no redeploy, no code change. `/settings/database` shows live Hyperdrive
health (SELECT 1 latency, pg_stat_activity, pg_locks, trigger presence,
dead-tuple bloat) instead of any local vault file.

## 3. Deploy & verify

```bash
npm run cf:check        # config + scripts + placeholder + header gates (predeploy:cf runs it)
npm run deploy:cf       # opennextjs-cloudflare build && deploy
npm run preview:cf      # local Wrangler preview of the built Worker
npx wrangler deploy --dry-run --outdir .wrangler/dry-run   # bundle size report
```

`cf:check` fails the deploy while placeholder IDs remain, and — when
`CF_API_TOKEN` + `CF_ACCOUNT_ID` are set — verifies live that Hyperdrive
caching is disabled via the Cloudflare API.

## 4. Data migration (Supabase → target PostgreSQL + R2)

```bash
chmod +x scripts/migrate-supabase-to-cloudflare.sh
SUPABASE_DIRECT_URL=… TARGET_POSTGRES_DIRECT_URL=… \
  ./scripts/migrate-supabase-to-cloudflare.sh
```

The script dumps in custom format (`--no-owner --no-privileges`) excluding
Supabase-internal schemas (`auth`, `storage`, `realtime`,
`supabase_functions`, `vault`, `graphql_public`), TOC-filters again,
restores with `--single-transaction --exit-on-error` (preserving `public`,
`pgcrypto`, `btree_gist`, `_prisma_migrations`, all triggers/functions),
syncs Storage objects to R2 when `SUPABASE_STORAGE_*` S3 credentials are
provided, then runs `scripts/pre-cutover-preflight.ts` and
`scripts/verify-financial-reconciliation.ts` against the target.

## 5. Backups (Workers cannot spawn pg_dump)

Both paths run `ops/cloudflare-backup-container/backup.sh` every 6 hours:
pg_dump → TOC-filtered restore verification → `age` encryption → upload
`.dump.age` + `.sha256` to `ERP_BACKUPS_BUCKET` → `BackupArchiveRecord` /
`RestoreDrillRun` ledger rows. Option A is the Cloudflare Container +
`pluck-backup` cron Worker (`ops/cloudflare-backup-container/`); Option B is
`.github/workflows/cloudflare-r2-encrypted-backup.yml` (gated on
`CF_BACKUP_ENABLED=true`). Directors list archives and trigger an immediate
run from `/settings/database` (webhook: `BACKUP_TRIGGER_WEBHOOK_URL` +
`CRON_SECRET`). The old in-app pg_dump download refuses on Workers
(`BACKUP_RUNS_AS_CONTAINER`) and stays available on Node runtimes.

## 6. Bundle/memory audit (128 MB isolates, 64 MiB Worker limit)

- `pg`/`@prisma/adapter-pg`/`@prisma/client` are `serverExternalPackages`
  (bundled by OpenNext's esbuild pass, not webpack).
- PDF fonts: workerd has no readable app fs — `src/lib/pdf/fonts.ts` falls
  back to embedded base64 faces (`fonts-data.json`, regenerable via
  `scripts/embed-pdf-fonts.py`); verified to render valid PDFs under Node.
- Excel importers are bounded (10 MB / 10,000-row statement cap; 5 MB
  Server-Action body limit; 8 MiB `/api/files` upload cap) and drop the raw
  buffer after parsing — no duplicate raw+parsed 10k-row copies are retained.
- Uncompressed size at verification (2026-12-26, sandbox): Next compile
  succeeded (46–54s warm cache); `.next/server` **JS payload = 13,740,418
  bytes (13.1 MiB)** excluding source maps (a further 38.1 MiB of `.map`
  files that never enter a Worker bundle). This repo's earlier OpenNext
  dry-run for the same dependency set measured **15,384 KiB raw / 3,862 KiB
  gzip** (`docs/CLOUDFLARE.md` §2); with the embedded fonts (+~1.6 MiB) the
  packaged Worker lands ≈17 MiB — comfortably under the 64 MiB limit. The
  final `opennextjs-cloudflare build` packaging step itself could not
  complete inside the 2 GB sandbox during verification (its internal
  `next build` finalization crawls over the sandbox filesystem; two
  attempts, 1500s + ~1000s, plus `--skipNextBuild` packaging attempts
  against a compile-complete `.next`), so re-run
  `wrangler deploy --dry-run` on a normal Node 22 workstation to record
  the exact packaged size before first deploy.

### 6.1 Known residual risk — Prisma WASM compiler in workerd

Prisma 7's query compiler is WebAssembly. A previous OpenNext attempt
(documented in `docs/CLOUDFLARE.md` §2) hit workerd's
"Wasm code generation disallowed by embedder" when the compiler was loaded
from bytes; `wrangler.jsonc` therefore carries a `CompiledWasm` rule for
`**/*.wasm`. **Post-deploy smoke test is mandatory**: load `/login`, sign in,
open a ledger page, and approve a test expense (exercises
`SELECT … FOR UPDATE` inside `$transaction`) through Hyperdrive before
pointing the production hostname. If the WASM error resurfaces, the options
in order are: (a) Prisma `runtime = "workerd"` generator in a Worker-only
build profile with a separately generated client, (b) keep the app on the
container architecture (documents/pluck-backup Workers unaffected either way).

## 7. Verification record

Recorded by the implementing change (re-run to refresh):

- `npx prisma validate` — PASS
- `npm run cf:check` — PASS with placeholders expected until §2 provisioning
- `npx vitest run` — full suite (see test report of the change)
- `npm run build` — **✓ Compiled successfully in 35.2s / 46s / 54s** across
  runs; the whole-project TypeScript stage cannot finish in the 2 GB
  sandbox (OOM-killed, exit 137) — scoped `tsc` over every touched file
  exits 0, and `ignoreBuildErrors` was used ONLY as a temporary
  sandbox-local switch to measure the bundle (restored byte-for-byte).
- `npx opennextjs-cloudflare build` — packaging blocked by the sandbox
  filesystem crawl described in §6 (not by the app); JS payload measured
  at 13.1 MiB (see §6). Re-run on Node 22 outside the sandbox.
- `npx tsx scripts/pre-cutover-preflight.ts` + `verify-financial-reconciliation.ts`

## 8. Rollback

Vercel project remains deployable from `main` until the Worker hostname is
proven (§6.1 smoke test). Rollback = point DNS back / redeploy Vercel;
PostgreSQL is untouched by the edge migration (additive migration 0029 only),
R2/KV state is additive, and the documents Worker keeps serving snapshots
throughout.
