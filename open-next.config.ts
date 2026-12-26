import { defineCloudflareConfig } from '@opennextjs/cloudflare';

/**
 * OpenNext (Cloudflare Workers) build configuration.
 *
 * The ERP is overwhelmingly `force-dynamic` (every dashboard reads live
 * PostgreSQL through Hyperdrive), so the default incremental cache backed
 * by static assets is sufficient; no ISR cache bindings are declared.
 * If ISR-heavy routes are added later, switch `incrementalCache` to the
 * R2 overlay (`@opennextjs/cloudflare/overlays/incremental-cache/r2-
 * incremental-cache`) and bind NEXT_INC_CACHE_R2_BUCKET in wrangler.jsonc.
 *
 * Memory/bundle posture (see docs/CLOUDFLARE_MIGRATION_RUNBOOK.md §Bundle):
 * `pg` / `@prisma/adapter-pg` are Next `serverExternalPackages` so the
 * driver is bundled by OpenNext's esbuild pass instead of webpack, PDF
 * fonts fall back to embedded base64 faces (workerd has no app fs), and
 * uploads are size-capped at the routes that buffer them.
 */
export default defineCloudflareConfig();
