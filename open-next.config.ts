import { defineCloudflareConfig } from '@opennextjs/cloudflare';

/**
 * OpenNext Cloudflare adapter configuration.
 *
 * Left at defaults on purpose: this ERP is server-rendered and permission
 * checked on every request, so there is no ISR/`use cache` layer to wire to R2,
 * Durable Objects or D1. Adding an incremental cache later is a change here,
 * not in the app.
 *
 * The adapter runs `npm run build` (prisma generate && next build) and then
 * transforms the output into `.open-next/worker.js`.
 */
export default defineCloudflareConfig();
