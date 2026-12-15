// Explicit configuration for migration and DDL operations. Never fall back to
// the pooled runtime URL when the direct connection is missing.
import 'dotenv/config';
import { defineConfig, env } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: env('DIRECT_DATABASE_URL') },
});
