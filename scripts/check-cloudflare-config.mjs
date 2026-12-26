#!/usr/bin/env node
/**
 * ============================================================================
 *  CLOUDFLARE DEPLOY CHECK — run automatically before `npm run deploy:cf`
 * ----------------------------------------------------------------------------
 *  Fails the deploy when the Worker configuration is incomplete or unsafe:
 *    • wrangler.jsonc parses, targets the OpenNext build output, uses a
 *      late-2026 compatibility_date and the nodejs_compat flag;
 *    • HYPERDRIVE / ERP_STORAGE_BUCKET / ERP_BACKUPS_BUCKET /
 *      ERP_SECURITY_KV / ASSETS bindings are all declared;
 *    • placeholder IDs (<REPLACE_WITH_…>) are replaced — the Hyperdrive
 *      binding MUST have been created with `--caching-disabled`, and when
 *      Cloudflare API credentials are present this script verifies the live
 *      Hyperdrive config really has caching disabled (row locks must never
 *      read a stale cache);
 *    • package.json carries the OpenNext scripts and no Vercel/Supabase SDKs;
 *    • vercel.json is gone; public/_headers carries the edge header policy.
 *
 *  Set CF_CONFIG_ALLOW_PLACEHOLDERS=1 to downgrade placeholder IDs to
 *  warnings (e.g. for a dry-run bundle measurement before provisioning).
 * ============================================================================
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const allowPlaceholders = process.env.CF_CONFIG_ALLOW_PLACEHOLDERS === '1';

let failures = 0;
let warnings = 0;
function check(name, ok, detail, { placeholder = false } = {}) {
  if (ok) {
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else if (placeholder && allowPlaceholders) {
    warnings += 1;
    console.log(`  WARN  ${name} — ${detail} (CF_CONFIG_ALLOW_PLACEHOLDERS=1)`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name} — ${detail}`);
  }
}

function readJsonc(path) {
  const raw = readFileSync(path, 'utf8');
  const stripped = raw
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n');
  return JSON.parse(stripped);
}

console.log('Cloudflare configuration check\n--------------------------------');

let wrangler = null;
try {
  wrangler = readJsonc(join(root, 'wrangler.jsonc'));
  check('wrangler.jsonc parses', true);
} catch (error) {
  check('wrangler.jsonc parses', false, String(error).slice(0, 160));
}

if (wrangler) {
  check('main points at the OpenNext worker', wrangler.main === '.open-next/worker.js', `main=${wrangler.main}`);
  check(
    'compatibility_flags includes nodejs_compat',
    Array.isArray(wrangler.compatibility_flags) && wrangler.compatibility_flags.includes('nodejs_compat'),
    `flags=${JSON.stringify(wrangler.compatibility_flags)}`,
  );
  check(
    'compatibility_date is late-2026',
    typeof wrangler.compatibility_date === 'string' && wrangler.compatibility_date >= '2026-06-01',
    `compatibility_date=${wrangler.compatibility_date}`,
  );
  check('ASSETS binding (OpenNext static assets)', wrangler.assets?.binding === 'ASSETS', `assets=${JSON.stringify(wrangler.assets)}`);

  const hyperdrive = (wrangler.hyperdrive ?? []).find((h) => h.binding === 'HYPERDRIVE');
  check('HYPERDRIVE binding declared', Boolean(hyperdrive), hyperdrive ? `id=${hyperdrive.id}` : 'missing');
  const hyperdrivePlaceholder = !hyperdrive?.id || String(hyperdrive.id).includes('REPLACE_WITH');
  check(
    'HYPERDRIVE id provisioned (create with --caching-disabled)',
    Boolean(hyperdrive?.id) && !hyperdrivePlaceholder,
    'replace <REPLACE_WITH_HYPERDRIVE_ID> via wrangler hyperdrive create --caching-disabled',
    { placeholder: true },
  );

  const r2 = wrangler.r2_buckets ?? [];
  for (const name of ['ERP_STORAGE_BUCKET', 'ERP_BACKUPS_BUCKET']) {
    check(`${name} R2 binding declared`, r2.some((b) => b.binding === name), `buckets=${r2.map((b) => b.binding).join(',')}`);
  }

  const kv = (wrangler.kv_namespaces ?? []).find((n) => n.binding === 'ERP_SECURITY_KV');
  check('ERP_SECURITY_KV binding declared', Boolean(kv), kv ? `id=${kv.id}` : 'missing');
  check(
    'ERP_SECURITY_KV id provisioned',
    Boolean(kv?.id) && !String(kv.id).includes('REPLACE_WITH'),
    'replace <REPLACE_WITH_ERP_SECURITY_KV_ID> via wrangler kv namespace create ERP_SECURITY_KV',
    { placeholder: true },
  );

  // Live Hyperdrive caching verification (only when credentials are present).
  // Uses `wrangler hyperdrive get` — the REST single-config route does not
  // exist (40401), while the CLI reads the same account state reliably.
  const apiToken = process.env.CF_API_TOKEN?.trim();
  const accountId = process.env.CF_ACCOUNT_ID?.trim();
  if (hyperdrive?.id && !hyperdrivePlaceholder && apiToken && accountId) {
    try {
      const { execFileSync } = await import('node:child_process');
      const out = execFileSync('npx', ['wrangler', 'hyperdrive', 'get', hyperdrive.id], {
        cwd: root,
        encoding: 'utf8',
        timeout: 120_000,
        env: { ...process.env, CLOUDFLARE_API_TOKEN: apiToken, CLOUDFLARE_ACCOUNT_ID: accountId },
      });
      const jsonStart = out.indexOf('{');
      const parsed = JSON.parse(out.slice(jsonStart, out.lastIndexOf('}') + 1));
      const disabled = parsed?.caching?.disabled === true;
      check('Hyperdrive caching is DISABLED (live)', disabled, `caching=${JSON.stringify(parsed?.caching)}`, {});
    } catch (error) {
      check('Hyperdrive caching is DISABLED (live)', false, `live check failed: ${String(error).slice(0, 160)}`);
    }
  } else if (!hyperdrivePlaceholder) {
    console.log('  SKIP  Hyperdrive live caching check — set CF_API_TOKEN + CF_ACCOUNT_ID to verify');
  }
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const scripts = pkg.scripts ?? {};
check('preview:cf script', /^opennextjs-cloudflare build/.test(scripts['preview:cf'] ?? ''), scripts['preview:cf']);
check('deploy:cf script', /^opennextjs-cloudflare build/.test(scripts['deploy:cf'] ?? ''), scripts['deploy:cf']);
check('cf:typegen script', /^wrangler types/.test(scripts['cf:typegen'] ?? ''), scripts['cf:typegen']);
const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
check('@opennextjs/cloudflare installed', Boolean(allDeps['@opennextjs/cloudflare']), allDeps['@opennextjs/cloudflare']);
check('wrangler v4+ installed', /^[\^~]?[4-9]/.test(allDeps.wrangler ?? ''), allDeps.wrangler);
check('pg installed', Boolean(allDeps.pg), allDeps.pg);
check(
  'no @supabase/* or @vercel/* dependencies',
  !Object.keys(allDeps).some((name) => name.startsWith('@supabase/') || name.startsWith('@vercel/')),
  Object.keys(allDeps).filter((name) => name.startsWith('@supabase/') || name.startsWith('@vercel/')).join(',') || 'clean',
);

check('vercel.json removed', !existsSync(join(root, 'vercel.json')));
const openNextConfig = join(root, 'open-next.config.ts');
check(
  'open-next.config.ts uses defineCloudflareConfig',
  existsSync(openNextConfig) && readFileSync(openNextConfig, 'utf8').includes('defineCloudflareConfig'),
);

const headersPath = join(root, 'public', '_headers');
const headersBody = existsSync(headersPath) ? readFileSync(headersPath, 'utf8') : '';
check('public/_headers enforces HSTS', headersBody.includes('Strict-Transport-Security'), '');
check('public/_headers sets X-Robots-Tag on /share/* + /api/reports/*', (headersBody.match(/X-Robots-Tag/g) ?? []).length >= 2);

console.log(`\n${failures} failure(s), ${warnings} warning(s)`);
if (failures > 0) {
  console.log('Deploy BLOCKED. Provision the missing Cloudflare resources per docs/CLOUDFLARE_MIGRATION_RUNBOOK.md.');
  process.exit(1);
}
console.log('Cloudflare configuration check passed.');
