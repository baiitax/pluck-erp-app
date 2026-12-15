import 'dotenv/config';
import { defineConfig, env } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // See the note in src/lib/db.ts: the Neon integration owns DATABASE_URL.
    url: process.env.PLUCK_DATABASE_URL?.trim() || env('DATABASE_URL'),
  },
});
