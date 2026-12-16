import 'dotenv/config';
import { defineConfig } from 'prisma/config';

/**
 * Prisma configuration.
 *
 * The datasource URL is OPTIONAL here on purpose.
 *
 * `prisma generate` only reads the schema — it never opens a connection — and
 * build boxes (Cloudflare, GitHub Actions, a fresh clone) have no database
 * credentials. Calling `env('DATABASE_URL')` made the *build* depend on the
 * database, which is exactly how a deploy failed with:
 *   PrismaConfigEnvError: Cannot resolve environment variable: DATABASE_URL.
 *
 * Commands that do connect (`migrate`, `db execute`, `studio`) read this same
 * value, so they still get the correct URL when it is configured — and if it is
 * missing they fail with Prisma's own connection error, not a config crash.
 *
 * `PLUCK_DATABASE_URL` still wins over `DATABASE_URL` (see src/lib/db.ts: the
 * Neon Vercel integration owns DATABASE_URL and injects it per deployment).
 */
const datasourceUrl = process.env.PLUCK_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  ...(datasourceUrl ? { datasource: { url: datasourceUrl } } : {}),
});
