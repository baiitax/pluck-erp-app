/**
 * ============================================================================
 *  CAPTURE MANUAL SCREENSHOTS — the Master Operations Manual's visual layer
 *  ---------------------------------------------------------------------------
 *  Drives the running Next.js app with Playwright (chromium) and writes clean,
 *  high-DPI PNGs into `docs/manual-assets/screenshots/`:
 *
 *    - 1440x900 desktop at 2x DPR for every chapter page,
 *    - 390x844 phone viewport for the mobile dock and the /share/[token]
 *      Smart Mobile View,
 *    - authenticated sequentially as one of the seven MANUAL role accounts
 *      (password `MANUAL_PASSWORD_REDACTED`, provisioned by
 *      scripts/provision-manual-roles.ts — verified by verifyPassword()),
 *
 *  Every capture waits for network idle + fonts + Recharts SVGs, records the
 *  page title and h1 to a manifest, and flags any page that rendered a Next.js
 *  error overlay or stayed on /login (a silently failed login).
 *
 *  Usage:
 *      node scripts/capture-manual-screenshots.ts            # full run
 *      node scripts/capture-manual-screenshots.ts --only=secret,users  # subset
 *
 *  The script needs the app running (default http://127.0.0.1:3300) — start it
 *  with `PORT=3300 npx next start -p 3300 -H 0.0.0.0` or `next dev`.
 * ============================================================================
 */
import { mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';

const BASE = process.env.MANUAL_BASE_URL ?? 'http://127.0.0.1:3300';
const CHROME =
  process.env.MANUAL_CHROME ??
  '/home/user/.cache/ms-playwright/chromium-1259/chrome-linux64/chrome';
const OUT = resolve(process.cwd(), 'docs/manual-assets/screenshots');
const MANIFEST = join(OUT, 'manifest.json');

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const DPR = Number(process.env.MANUAL_DPR ?? 1.5);

/** The seven manual role accounts (see scripts/provision-manual-roles.ts). */
const ACCOUNTS = {
  director: 'director.manual@pluckagro.com',
  cfo: 'cfo.manual@pluckagro.com',
  accountant: 'accountant.manual@pluckagro.com',
  hr: 'hr.manual@pluckagro.com',
  hod: 'hod.manual@pluckagro.com',
  farm: 'farm.abuja.manual@pluckagro.com',
  ops: 'ops.manual@pluckagro.com',
} as const;
type RoleKey = keyof typeof ACCOUNTS;
const PASSWORD = process.env.MANUAL_PASSWORD ?? 'MANUAL_PASSWORD_REDACTED';

interface Shot {
  key: string;
  role: RoleKey;
  path: string;
  caption: string;
  /** 'desktop' (1440x900 @2x) | 'phone' (390x844 @2x) | 'full' (full page height) */
  mode?: 'desktop' | 'phone' | 'full';
  /** Optional capture timing override in ms (default 2500 for SPA charts). */
  settle?: number;
  /** Optional pre-capture interaction (click a tab, open a drawer...). */
  act?: 'open_portal_toggle' | 'command_palette' | 'mobile_dock' | 'collapse_sidebar';
}

// ---------------------------------------------------------------------------
//  THE SHOT LIST — ordered by chapter
// ---------------------------------------------------------------------------
const SHOTS: Shot[] = [
  // Chapter 1 — shell, navigation, auth chrome
  { key: 'login', role: 'director', path: '/login', caption: 'The sign-in screen — the only unauthenticated route' },
  { key: 'shell-director-dashboard', role: 'director', path: '/', caption: 'CFO Financial Control Center as the Director sees it', mode: 'full' },
  { key: 'shell-command-palette', role: 'director', path: '/dashboard/executive', caption: 'The ⌘K command palette', act: 'command_palette' },
  { key: 'shell-portal-toggle', role: 'director', path: '/dashboard/executive', caption: 'Portal mode toggle: Executive Control → Accounting → HR', act: 'open_portal_toggle' },
  { key: 'shell-collapsed-rail', role: 'director', path: '/dashboard/executive', caption: 'The 72px icon rail', act: 'collapse_sidebar' },

  // Chapter 4 — Executive & CFO suite
  { key: 'exec-dashboard', role: 'director', path: '/dashboard/executive', caption: 'Director command dashboard', mode: 'full' },
  { key: 'cfo-control-center', role: 'cfo', path: '/', caption: 'CFO control center — asset-backed EV, IAS 2 income statement', mode: 'full' },
  { key: 'liquidity', role: 'cfo', path: '/dashboard/liquidity', caption: 'Liquidity: cash runway, burn, maturity buckets', mode: 'full' },
  { key: 'management-report', role: 'cfo', path: '/reports/management', caption: 'Monthly management report', mode: 'full' },
  { key: 'closing-year', role: 'cfo', path: '/reports/closing-year', caption: 'Closing year pack', mode: 'full' },

  // Chapter 5 — Procurement, milling, stock
  { key: 'suppliers', role: 'hod', path: '/suppliers', caption: 'Supplier register', mode: 'full' },
  { key: 'stock-purchases', role: 'hod', path: '/procurement/stock-purchases', caption: 'Stock purchases (weighbridge receipts)', mode: 'full' },
  { key: 'stock-purchase-approve', role: 'director', path: '/procurement/stock-purchases/approve', caption: 'Approve raw stock — HOD maker, Director/CFO checker', mode: 'full' },
  { key: 'stock-dashboard', role: 'ops', path: '/dashboard/stock', caption: 'Stock & milling operations dashboard', mode: 'full' },
  { key: 'products', role: 'ops', path: '/inventory/products', caption: 'Products & grades', mode: 'full' },
  { key: 'daily-cleaning', role: 'ops', path: '/inventory/daily-cleaning', caption: 'Daily cleaning — raw KG in, 8 grades out, mass balance', mode: 'full' },
  { key: 'daily-cleaning-approve', role: 'hod', path: '/inventory/daily-cleaning/approve', caption: 'Approve a cleaning run', mode: 'full' },
  { key: 'transfers', role: 'ops', path: '/inventory/transfers', caption: 'Grade transfers', mode: 'full' },
  { key: 'stock-counts', role: 'ops', path: '/inventory/stock-counts', caption: 'Blind stock count (floor view, book figures masked)', mode: 'full' },
  { key: 'stock-reconciliation', role: 'cfo', path: '/inventory/reconciliation', caption: 'CFO variance reconciliation', mode: 'full' },
  { key: 'cost-calculator', role: 'hod', path: '/tools/cost-calculator', caption: '22MT container unit economics & breakeven FOB', mode: 'full' },

  // Chapter 6 — Sales, export, logistics, share
  { key: 'customers', role: 'hod', path: '/customers', caption: 'Customer register', mode: 'full' },
  { key: 'purchase-orders', role: 'hod', path: '/sales/purchase-orders', caption: 'Sales purchase orders', mode: 'full' },
  { key: 'approve-po', role: 'director', path: '/sales/approve-po', caption: 'Approve a sales purchase order', mode: 'full' },
  { key: 'customer-payments', role: 'cfo', path: '/sales/customer-payments', caption: 'Customer receipts & realized FX', mode: 'full' },
  { key: 'dispatches', role: 'hod', path: '/logistics/dispatches', caption: 'Dispatches & waybills', mode: 'full' },
  { key: 'export-ledger', role: 'hod', path: '/logistics/export-ledger', caption: 'Export ledger', mode: 'full' },
  { key: 'waste-sales', role: 'hod', path: '/sales/waste-sales', caption: 'Waste (by-product) sales', mode: 'full' },
  { key: 'documents', role: 'director', path: '/documents', caption: 'Shareable documents hub', mode: 'full' },

  // Chapter 7 — Treasury, mandates, expenses, payables
  { key: 'banks', role: 'cfo', path: '/treasury/banks', caption: 'Bank accounts — NGN operational & USD domiciliary', mode: 'full' },
  { key: 'fx-rates', role: 'cfo', path: '/treasury/fx-rates', caption: 'FX rates register', mode: 'full' },
  { key: 'bank-instructions', role: 'cfo', path: '/treasury/bank-instructions', caption: 'Bank instructions — letterhead mandates', mode: 'full' },
  { key: 'imprest', role: 'cfo', path: '/treasury/imprest', caption: 'Imprest / petty cash', mode: 'full' },
  { key: 'investments', role: 'cfo', path: '/treasury/investments', caption: 'Investments & placements', mode: 'full' },
  { key: 'fixed-assets', role: 'cfo', path: '/treasury/fixed-assets', caption: 'Fixed asset register', mode: 'full' },
  { key: 'expenses', role: 'cfo', path: '/finance/expenses', caption: 'Expenses — batch daily factory & admin workspace', mode: 'full' },
  { key: 'finance-payables', role: 'cfo', path: '/finance/payables', caption: 'Investor payables & Sukuk', mode: 'full' },
  { key: 'periods', role: 'cfo', path: '/finance/periods', caption: 'Fiscal periods & close register', mode: 'full' },
  { key: 'tickets', role: 'director', path: '/governance/tickets', caption: 'Approval tickets', mode: 'full' },
  { key: 'users', role: 'director', path: '/settings/users', caption: 'Users, roles & audit inspection', mode: 'full' },

  // Chapter 8 — Poultry
  { key: 'farm-hub', role: 'farm', path: '/farm', caption: 'Farm Hub — biosecurity command center', mode: 'full' },
  { key: 'farm-flocks', role: 'farm', path: '/farm/flocks', caption: 'Flock batches', mode: 'full' },
  { key: 'farm-daily-logs', role: 'farm', path: '/farm/daily-logs', caption: 'Daily pen logs', mode: 'full' },
  { key: 'farm-eggs', role: 'farm', path: '/farm/eggs', caption: 'Egg collections — 5-grade & crate matrix', mode: 'full' },
  { key: 'farm-feed-vet', role: 'farm', path: '/farm/feed-vet', caption: 'Feed & veterinary store', mode: 'full' },
  { key: 'farm-health', role: 'farm', path: '/farm/health', caption: 'Health & biosecurity', mode: 'full' },
  { key: 'farm-sales', role: 'farm', path: '/farm/sales', caption: 'Farm gate sales', mode: 'full' },
  { key: 'farm-expenses', role: 'farm', path: '/farm/expenses', caption: 'Site-attributed farm expenses', mode: 'full' },
  { key: 'farm-daily-report', role: 'farm', path: '/farm/daily-report', caption: 'Farm daily report', mode: 'full' },
  { key: 'farm-house', role: 'cfo', path: '/finance/farm-house', caption: 'CFO Farm House — 5-tab portal', mode: 'full' },

  // Chapter 9 — Accounting (QuickBooks-grade)
  { key: 'books-health', role: 'accountant', path: '/accounting', caption: 'Books Health hub', mode: 'full' },
  { key: 'chart-of-accounts', role: 'accountant', path: '/accounting/chart-of-accounts', caption: 'Chart of accounts', mode: 'full' },
  { key: 'journals', role: 'accountant', path: '/accounting/journals', caption: 'Journals studio', mode: 'full' },
  { key: 'bank-feeds', role: 'accountant', path: '/accounting/bank-feeds', caption: 'Bank feeds — statement-centric workbench', mode: 'full' },
  { key: 'reconciliation', role: 'accountant', path: '/accounting/reconciliation', caption: 'Reconciliation workbench', mode: 'full' },
  { key: 'accounting-payables', role: 'accountant', path: '/accounting/payables', caption: 'Vendor bills & payables', mode: 'full' },
  { key: 'accounting-receivables', role: 'accountant', path: '/accounting/receivables', caption: 'Customer invoices & receivables', mode: 'full' },
  { key: 'taxes', role: 'accountant', path: '/accounting/taxes', caption: 'VAT & withholding tax schedules', mode: 'full' },
  { key: 'budgets', role: 'accountant', path: '/accounting/budgets', caption: 'Divisional budgets', mode: 'full' },
  { key: 'accounting-reports', role: 'accountant', path: '/accounting/reports', caption: 'Financial statements', mode: 'full' },
  { key: 'period-close', role: 'accountant', path: '/accounting/period-close', caption: 'Period close wizard', mode: 'full' },

  // Chapter 10 — HR & payroll
  { key: 'hr-hub', role: 'hr', path: '/hr', caption: 'HR command hub', mode: 'full' },
  { key: 'hr-recruitment', role: 'hr', path: '/hr/recruitment', caption: 'Recruitment — requisitions & candidates', mode: 'full' },
  { key: 'hr-employees', role: 'hr', path: '/hr/employees', caption: 'Employee master', mode: 'full' },
  { key: 'hr-attendance', role: 'hr', path: '/hr/attendance', caption: 'Shift attendance & overtime', mode: 'full' },
  { key: 'hr-piece-rate', role: 'hr', path: '/hr/piece-rate', caption: 'Casual piece-rate work sheets', mode: 'full' },
  { key: 'hr-leave', role: 'hr', path: '/hr/leave', caption: 'Leave & relief', mode: 'full' },
  { key: 'hr-loans-advances', role: 'hr', path: '/hr/loans-advances', caption: 'Staff loans & advances', mode: 'full' },
  { key: 'hr-payroll', role: 'hr', path: '/hr/payroll', caption: 'Payroll — statutory parameters & runs', mode: 'full' },
  { key: 'hr-performance', role: 'hr', path: '/hr/performance', caption: 'Performance appraisals', mode: 'full' },
  { key: 'hr-relations', role: 'hr', path: '/hr/relations', caption: 'Employee relations & disciplinary cases', mode: 'full' },
  { key: 'hr-offboarding', role: 'hr', path: '/hr/offboarding', caption: 'Offboarding & terminal settlement', mode: 'full' },
  { key: 'my-hr', role: 'hr', path: '/my-hr', caption: 'Employee self-service (/my-hr)', mode: 'full' },
  { key: 'hr-leave-hod', role: 'hod', path: '/hr/leave', caption: 'HOD leave approval queue (the one HR page HOD may open)', mode: 'full' },

  // Mobile (390x844 @2x)
  { key: 'mobile-ops-home', role: 'ops', path: '/dashboard/stock', caption: 'OPERATIONS_STAFF — phone view of Stock & Milling', mode: 'phone' },
  { key: 'mobile-farm-home', role: 'farm', path: '/farm', caption: 'FARM_MANAGER — phone view of the Farm Hub', mode: 'phone' },
  { key: 'mobile-hr-home', role: 'hr', path: '/hr', caption: 'HR_MANAGER — phone view of the HR Hub', mode: 'phone' },
  { key: 'mobile-dock', role: 'ops', path: '/dashboard/stock', caption: 'The 5-slot mobile bottom dock', mode: 'phone', act: 'mobile_dock' },
];

// ---------------------------------------------------------------------------
//  Capture helpers
// ---------------------------------------------------------------------------
function isErrorOverlay(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const t = document.body?.innerText ?? '';
    return (
      /Unhandled Runtime Error|Application error: a (server|client)-side exception|__next_error__/.test(t) ||
      document.querySelectorAll('nextjs-portal').length > 0 && /error/i.test(t.slice(0, 2000))
    );
  });
}

async function settle(page: Page, ms: number) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(ms);
  await page.evaluate(() => (document as unknown as { fonts?: { ready: Promise<unknown> } }).fonts?.ready).catch(() => {});
  // Recharts renders after the first paint, so the document height keeps
  // growing for several seconds. Poll until it has been stable for 3 reads.
  let last = -1;
  let stable = 0;
  for (let i = 0; i < 16; i += 1) {
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    if (h === last) stable += 1; else { stable = 0; last = h; }
    if (stable >= 3) break;
    await page.waitForTimeout(750);
  }
  const svg = await page.$$('svg.recharts-surface');
  if (svg.length) await page.waitForTimeout(700);
}

async function login(context: BrowserContext, role: RoleKey): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'commit', timeout: 45_000 });
  await page.fill('#login-identifier', ACCOUNTS[role]);
  await page.fill('#login-password', PASSWORD);
  await page.click('button[type="submit"]', { timeout: 20_000 });
  await page.waitForTimeout(5500);
  const url = page.url();
  if (/\/login/.test(url)) throw new Error(`Login failed for ${role} (${ACCOUNTS[role]}) — still on ${url}`);
  return page;
}

async function act(page: Page, kind: Shot['act']): Promise<void> {
  if (!kind) return;
  try {
    if (kind === 'command_palette') {
      await page.keyboard.press('Control+K');
      await page.waitForTimeout(900);
    } else if (kind === 'open_portal_toggle') {
      const btn = page.locator('button:has-text("Switch to"), button:has-text("Portal"), [aria-label*="portal" i]').first();
      if (await btn.count()) { await btn.click(); await page.waitForTimeout(900); }
    } else if (kind === 'collapse_sidebar') {
      const btn = page.locator('button[aria-label*="sidebar" i], button[aria-label*="Collapse" i], button[title*="ollapse" i]').first();
      if (await btn.count()) { await btn.click(); await page.waitForTimeout(800); }
    } else if (kind === 'mobile_dock') {
      await page.waitForTimeout(600);
    }
  } catch { /* an interaction that is not present on this build is non-fatal */ }
}

// ---------------------------------------------------------------------------
//  Main
// ---------------------------------------------------------------------------
async function main() {
  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  const only = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',')) : null;

  mkdirSync(OUT, { recursive: true });
  // A re-run is a clean capture: keep manifest.json, drop stale PNGs.
  for (const f of readdirSync(OUT)) if (f.endsWith('.png')) rmSync(join(OUT, f));

  const shots = SHOTS.filter((s) => !only || only.has(s.key));
  const byRole = new Map<RoleKey, Shot[]>();
  for (const s of shots) byRole.set(s.role, [...(byRole.get(s.role) ?? []), s]);

  const manifest: Record<string, { file: string; caption: string; path: string; role: string; title: string; h1: string; width: number; height: number; errors: boolean; capturedAt: string }> = {};
  const failures: string[] = [];

  const browser: Browser = await chromium.launch({
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });

  try {
    for (const [role, roleShots] of byRole) {
      const desktopCtx = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: DPR, locale: 'en-NG', timezoneId: 'Africa/Lagos' });
      const phoneCtx = await browser.newContext({ viewport: PHONE, deviceScaleFactor: DPR, locale: 'en-NG', timezoneId: 'Africa/Lagos', isMobile: true, hasTouch: true });
      let desktopPage: Page | null = null;
      let phonePage: Page | null = null;

      for (const shot of roleShots) {
        const mode = shot.mode ?? 'desktop';
        const isPhone = mode === 'phone';
        try {
          let page: Page;
          if (isPhone) {
            if (!phonePage) phonePage = await login(phoneCtx, role);
            page = phonePage;
          } else {
            if (!desktopPage) desktopPage = await login(desktopCtx, role);
            page = desktopPage;
          }
          await page.goto(`${BASE}${shot.path}`, { waitUntil: 'commit', timeout: 45_000 });
          await settle(page, shot.settle ?? (mode === 'full' ? 2600 : 2000));
          await act(page, shot.act);
          const errors = await isErrorOverlay(page);
          const title = await page.title().catch(() => '');
          const h1 = await page.locator('h1').first().innerText().catch(() => '');
          const file = `${shot.key}.png`;
          const wantFull = mode === 'full';
          // A 12,000-pixel full-page bitmap is unreadable at manual scale and
          // costs the sandbox its memory. Every "full" shot is therefore a
          // clipped window: the viewport PLUS the top of the page down to a
          // readable ceiling (MAX_FULL_HEIGHT CSS px). At 1.5x DPR that is a
          // ~3240x4050 raster — crisp in print, cheap in RAM.
          const MAX_FULL_HEIGHT = 2700;
          if (wantFull) {
            const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
            const cap = Math.min(pageHeight, MAX_FULL_HEIGHT);
            // Make the whole page scrollable to `cap` so captureBeyondViewport
            // has a real box to paint.
            await page.setViewportSize({ width: DESKTOP.width, height: cap });
            await page.waitForTimeout(500);
            await page.screenshot({ path: join(OUT, file) });
            await page.setViewportSize(DESKTOP);
          } else {
            await page.screenshot({ path: join(OUT, file) });
          }
          const dims = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
          manifest[shot.key] = { file, caption: shot.caption, path: shot.path, role, title, h1: h1.replace(/\s+/g, ' ').slice(0, 120), width: dims.w, height: dims.h, errors, capturedAt: new Date().toISOString() };
          if (errors) failures.push(`${shot.key} (error overlay)`);
          // A login bounce means the role cannot open the page — record it, do not hide it.
          const landed = new URL(page.url()).pathname;
          const requested = shot.path.split('?')[0] ?? shot.path;
          const entry = manifest[shot.key];
          if (entry && !isPhone && landed !== requested && !/^\/$/.test(requested) && landed !== '/') {
            entry.caption += ` [redirected to ${landed}]`;
          }
          console.log(`  ${errors ? 'ERR ' : 'ok  '} ${role.padEnd(11)} ${shot.key.padEnd(26)} → ${file} (${dims.w}x${dims.h}) ${landed !== requested ? '↪ ' + landed : ''}`);
        } catch (e) {
          failures.push(`${shot.key}: ${(e as Error).message.slice(0, 140)}`);
          console.log(`  FAIL ${role.padEnd(11)} ${shot.key.padEnd(26)} ${(e as Error).message.slice(0, 120)}`);
        }
      }
      await desktopCtx.close().catch(() => {});
      await phoneCtx.close().catch(() => {});
    }
  } finally {
    await browser.close();
  }

  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`\n▸ captured ${Object.keys(manifest).length}/${shots.length} screenshots → ${OUT}`);
  if (failures.length) {
    console.log(`  ${failures.length} problem(s):`);
    for (const f of failures) console.log(`   - ${f}`);
  }
  process.exit(failures.length ? 1 : 0);
}

void main();
