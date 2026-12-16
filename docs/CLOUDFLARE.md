# Deploying to Cloudflare (Workers)

Status: **build path workable, runtime needs one more change.** This page records
what was measured on 16 Dec 2026, so nobody re-discovers it.

---

## 1. The error that stopped the first attempt

```
Failed to load config file "/opt/buildhome/repo" as a TypeScript/JavaScript module.
Error: PrismaConfigEnvError: Cannot resolve environment variable: DATABASE_URL.
```

`prisma.config.ts` called `env('DATABASE_URL')`, which **throws when the variable
is missing** — and `prisma generate` never connects to a database, so the build
was made to depend on a database it does not use. Fixed by treating the URL as
optional:

```ts
const datasourceUrl = process.env.PLUCK_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
export default defineConfig({ schema: …, migrations: …, ...(datasourceUrl ? { datasource: { url: datasourceUrl } } : {}) });
```

Verified: `env -u DATABASE_URL -u PLUCK_DATABASE_URL npx prisma generate` now
succeeds. `migrate` / `db execute` still get the URL when it is configured.

## 2. Use Workers, not Pages

The failing log shows a **Pages** build (`/opt/buildhome/repo`, "Executing user
build command: npm run build"). A Next.js app with server components, server
actions, Prisma and middleware cannot run on Pages — Pages has no Node runtime.
The supported path is **Workers + `@opennextjs/cloudflare`**, which runs Next.js
in its Node runtime on `workerd`.

Files added:

| File | Purpose |
| --- | --- |
| `wrangler.jsonc` | Worker name, `main: .open-next/worker.js`, assets binding, `nodejs_compat`, vars |
| `open-next.config.ts` | `defineCloudflareConfig()` (no ISR/`use cache` to wire) |
| `package.json` | `cf:build`, `cf:preview`, `cf:deploy`, `cf:typegen` |
| `.dev.vars.example` | local secrets template for `cf:preview` |

Adapter versions that work here: `@opennextjs/cloudflare 1.21.0`, `wrangler 4.174.0`,
Next.js `16.5.1`, `compatibility_date 2026-11-16`.

## 3. Measured facts

- `npx opennextjs-cloudflare build` **completes**: `.open-next/worker.js` is produced
  and the whole route table is transformed (Next 16.5.1 is fully supported).
- Bundle: **15,384 KiB raw / 3,862 KiB gzip**. Workers Free caps the compressed
  bundle at 3 MiB, so **Cloudflare Workers Paid ($5/mo) is required**. Paid also
  lifts the 10 ms CPU cap, which our scrypt/bcrypt password verification needs.
- Node.js middleware is **experimental** in the adapter (`proxy.ts`). It builds and
  runs, with a warning. If it ever misbehaves, the fix is to move the session check
  into the `(dashboard)` layout (which already re-checks the database row).
- `next build` for Vercel is unaffected by any of this.

## 4. The wall: Prisma 7's WASM query compiler

`wrangler` dev/preview served `/login` fine (static + RSC, no database), but every
database call returned HTTP 503 with this in the Worker log:

```
prisma:error WebAssembly.Module(): Wasm code generation disallowed by embedder
```

Cause: the generated client decodes its query compiler from a base64 string and
calls `new WebAssembly.Module(bytes)` at runtime
(`src/generated/prisma/internal/class.ts`). **Workers refuse dynamic WASM
compilation by design.**

Known fixes, in the order they were adopted upstream:

1. **Generate a workerd-flavoured client**: add `runtime = "workerd"` to the
   `prisma-client` generator block. It then emits a *static* `.wasm` import,
   which the bundler ships as a `CompiledWasm` module instead of compiling at
   runtime.
2. **Teach the bundler about it**: in `wrangler.jsonc`,
   `"rules": [{ "type": "CompiledWasm", "globs": ["**/*.wasm"] }]`.
3. **Per-request Prisma client.** Workers cannot reuse a socket across requests;
   the module-level singleton in `src/lib/db.ts` is only correct on Node. On
   Workers the client must be created per request (the pool is then Hyperdrive's
   job). This is a real change to the file every page depends on.
4. **Hyperdrive** in front of Postgres:
   ```
   npx wrangler hyperdrive create pluck-erp \
     --connection-string="postgres://…"
   ```
   then bind it in `wrangler.jsonc` and set `PLUCK_DATABASE_URL` from
   `env.HYPERDRIVE.connectionString`.

**Implemented here.** `prisma/schema.prisma` now declares two generators —
`client` (default/Node → `src/generated/prisma`) and `clientWorkerd`
(`runtime = "workerd"` → `src/generated/prisma-workerd`) — and
`scripts/prisma-runtime.mjs` installs the workerd build over
`src/generated/prisma` only when `CF_WORKERD=1` (set by `npm run cf:build`),
stashing the Node client so the next `prisma generate` restores it. `src/lib/db.ts`
detects the Workers runtime from `navigator.userAgent`, caps the pool at one
connection and never keeps an idle socket (Workers cannot reuse a socket across
requests). `wrangler.jsonc` carries the `CompiledWasm` rule.

**Where it still stops.** The Next.js build cannot swallow Prisma's workerd
client: its wasm import is `./query_compiler_fast_bg.wasm?module`, a Wrangler
convention that Next's bundler does not understand. Measured on this repo:

| Build | Result |
| --- | --- |
| `next build` (Turbopack, default) | hangs at "Creating an optimized production build" — killed at 28 min |
| `next build --webpack` | server worker `SIGKILL` (out of memory) after 5 min |

So the remaining work is to keep that wasm import out of Next's graph and let
OpenNext's esbuild + Wrangler compile it (upstream fixed this for
`@prisma/adapter-pg` in opennextjs/cloudflare#1359; our adapter is 1.21.0, and
the hang happens before its patch step runs). Until that is solved on this
codebase, Prisma 7 + Next 16 on Workers is not deployable as-is.

## 5. Secrets and variables

```bash
npx wrangler secret put PLUCK_DATABASE_URL   # Neon pooled / Hyperdrive connection string
npx wrangler secret put AUTH_SECRET          # same 32-byte secret as Vercel
npx wrangler secret put NEXT_PUBLIC_APP_URL  # https://<worker-host>
```

Non-secret vars live in `wrangler.jsonc` (`vars`). `npx wrangler deploy` **overwrites**
dashboard-set variables unless `--keep-vars` is passed — `npm run cf:deploy` does.

## 6. Three ways to finish, cheapest first

1. **Cloudflare Containers** (recommended if the goal is "runs on Cloudflare,
   keeps Neon"). The Node build already works: package it in a container, bind it
   to a Worker route. No wasm problem, no OpenNext, `next start` unchanged, Neon
   connection string untouched. Needs a Dockerfile + `wrangler` container config,
   and Containers is a paid product.
2. **Workers + OpenNext** (the purist option). Finish the wasm-bundling work in
   §4: keep Prisma out of Next's graph, let Wrangler compile the module, then
   prove it with `npm run cf:preview` hitting `/api/health/db` → `{"ok":true}`
   before deploying. Uncertain until proven; verify in `preview`, never straight
   on a deploy.
3. **Vercel today** (live and verified), with Cloudflare in front for DNS/CDN/WAF.

Whichever way it goes, keep Neon: nothing above changes the database, the schema
or the migrations.
