#!/usr/bin/env node
/**
 * Point the app at the right Prisma client for the target runtime.
 *
 * Prisma 7 generates one client per runtime:
 *   • default (Node/Vercel)  — query compiler decoded from base64
 *   • workerd (Cloudflare)   — query compiler imported as a static .wasm
 *
 * Both are produced by a single `prisma generate`. This script installs the
 * workerd build into `src/generated/prisma` when CF_WORKERD=1 (set by
 * `npm run cf:build`) and leaves the Node build alone otherwise, so `next build`
 * for Vercel is untouched.
 *
 * Run `npm run prisma:generate` to restore the Node client afterwards.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const nodeDir = join(root, 'src/generated/prisma');
const workerdDir = join(root, 'src/generated/prisma-workerd');
const stashDir = join(root, 'src/generated/.prisma-node-stash');

const log = (message) => console.log(`[prisma-runtime] ${message}`);

function generate(extra = []) {
  execFileSync('npx', ['prisma', 'generate', ...extra], { cwd: root, stdio: 'inherit' });
}

if (process.env.CF_WORKERD !== '1') {
  // Node target: make sure the default client is what sits in `src/generated/prisma`.
  if (existsSync(stashDir)) {
    rmSync(nodeDir, { recursive: true, force: true });
    renameSync(stashDir, nodeDir);
    log('restored the Node client from the stash');
  }
  process.exit(0);
}

log('Cloudflare Workers target — installing the workerd client');

// 1. Both clients from one schema.
if (!existsSync(workerdDir)) generate();
else log('reusing the generated workerd client');

if (!existsSync(workerdDir)) {
  console.error('[prisma-runtime] prisma did not emit src/generated/prisma-workerd');
  process.exit(1);
}

// 2. Stash the Node client so a later Vercel/generate run can restore it.
if (existsSync(stashDir)) rmSync(stashDir, { recursive: true, force: true });
mkdirSync(dirname(stashDir), { recursive: true });
if (existsSync(nodeDir)) renameSync(nodeDir, stashDir);

// 3. Install the workerd client where the app imports it from.
cpSync(workerdDir, nodeDir, { recursive: true });
log('workerd client in place — build will bundle the static .wasm query compiler');
