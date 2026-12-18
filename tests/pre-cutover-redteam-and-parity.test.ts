/**
 * ============================================================================
 *  PRE-CUTOVER RED-TEAM & PARITY REGRESSION SUITE
 *  ---------------------------------------------------------------------------
 *  One test per remediation in `docs/PRE_CUTOVER_SECURITY_AND_WORKFLOW_AUDIT.md`.
 *  Each test pins the *behaviour that was wrong* so a future edit cannot quietly
 *  reintroduce it:
 *
 *    Pillar 3  period status · hen-day aggregation · windowOf sign convention
 *    Pillar 4  dual control on farm approvals · ref allocator shape ·
 *              session-version claim · action error text
 *    Pillar 1  CSV formula guard · mobile nav badge omission · palette entries
 *
 *  Pure-function tests run directly; the file-level assertions read source and
 *  fail if a fixed call site is ever reverted to the old shape.
 * ============================================================================
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { describeActionError } from '@/lib/action-error-text';
import { decideDualControl, MIN_SELF_APPROVAL_REASON } from '@/lib/dual-control';
import { buildDailyReportPayload, type DailyLogInput } from '@/lib/farm-daily-report';
import { defaultYearFor, parseSeason, periodStatus, resolvePeriod } from '@/lib/period';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

/**
 * Slice one exported function: from its `export async function <name>` line to
 * the next top-level `export`. Brace-walking is unreliable here because several
 * signatures carry an inline object type in the return position.
 */
function bodyOf(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}`);
  if (start === -1) throw new Error(`not found: ${name}`);
  const next = src.indexOf('\nexport ', start + 1);
  return src.slice(start, next === -1 ? src.length : next);
}

// ---------------------------------------------------------------------------
//  Pillar 3 — calculation consistency
// ---------------------------------------------------------------------------

describe('period status (Topbar truth, audit 3.8)', () => {
  const season = parseSeason(undefined);
  const period = resolvePeriod(season, defaultYearFor(season));

  it('reports OPEN for a day inside the window', () => {
    const mid = new Date(period.start.getTime() + 86_400_000);
    expect(periodStatus(period, mid).status).toBe('OPEN');
    expect(periodStatus(period, mid).label).toBe('Period OPEN');
    expect(periodStatus(period, mid).windowLabel).toMatch(/^\d{4}-\d{2}-\d{2} → \d{4}-\d{2}-\d{2}$/);
  });

  it('reports CLOSED once the window has ended, never OPEN', () => {
    const after = new Date(period.end.getTime() + 3 * 86_400_000);
    const s = periodStatus(period, after);
    expect(s.status).toBe('CLOSED');
    expect(s.label).toContain('CLOSED');
    expect(s.windowLabel).toMatch(/^\d{4}-\d{2}-\d{2} → \d{4}-\d{2}-\d{2}$/);
    expect(s.daysSinceClose).toBeGreaterThan(0);
  });

  it('reports NOT STARTED before the window opens', () => {
    const before = new Date(period.start.getTime() - 86_400_000);
    const s = periodStatus(period, before);
    expect(s.status).toBe('UPCOMING');
    expect(s.upcoming).toBe(true);
  });

  it('Topbar no longer hard-codes the OPEN chip', () => {
    const src = read('src/components/layout/Topbar.tsx');
    expect(src).not.toMatch(/>\s*Period OPEN\s*</);
    expect(src).toContain('periodStatus');
  });
});

describe('hen-day aggregation (audit 3.5)', () => {
  const base = {
    reportDate: '2026-06-01',
    siteLabel: 'All farm sites (consolidated)',
    logs: [] as DailyLogInput[],
    intakes: [],
    sales: [],
    expenses: [],
    inputReceiptsNgn: '0',
    inputReceipts: 0,
    eggRoomValueNgn: '0',
    feedVetStoreNgn: '0',
    biologicalAssetsNgn: '0',
    pendingSalesNgn: '0',
    pendingSalesCount: 0,
    abnormalThresholdPct: '0.50',
  };

  it('a flock with two same-day collections reports total eggs over hens, not the last row', () => {
    const payload = buildDailyReportPayload({
      ...base,
      eggs: [
        { collectionRef: 'E1', batchRef: 'B-01', totalEggsCollected: 1000, goodSalableEggs: 990, crackedEggs: 5, brokenSpoiledEggs: 5, henDayProductionPct: '20.00', openingLiveHens: 5000 },
        { collectionRef: 'E2', batchRef: 'B-01', totalEggsCollected: 1100, goodSalableEggs: 1090, crackedEggs: 5, brokenSpoiledEggs: 5, henDayProductionPct: '22.00', openingLiveHens: 5000 },
      ],
    });
    const flock = payload.flocks.find((f) => f.batchRef === 'B-01')!;
    // 2,100 eggs over 5,000 hens = 42.00% — NOT the 22.00% the second row carried.
    expect(flock.eggsCollected).toBe(2100);
    expect(flock.henDayPct).toBe('42.00');
  });

  it('falls back to the recorded row percentage when the hen count is absent', () => {
    const payload = buildDailyReportPayload({
      ...base,
      eggs: [
        { collectionRef: 'E1', batchRef: 'B-02', totalEggsCollected: 800, goodSalableEggs: 800, crackedEggs: 0, brokenSpoiledEggs: 0, henDayProductionPct: '80.00' },
      ],
    });
    const flock = payload.flocks.find((f) => f.batchRef === 'B-02')!;
    expect(flock.henDayPct).toBe('80.00');
  });

  it('weights the report average by hens, not by row count', () => {
    const payload = buildDailyReportPayload({
      ...base,
      eggs: [
        { collectionRef: 'E1', batchRef: 'BIG', totalEggsCollected: 4000, goodSalableEggs: 4000, crackedEggs: 0, brokenSpoiledEggs: 0, henDayProductionPct: '80.00', openingLiveHens: 5000 },
        { collectionRef: 'E2', batchRef: 'SMALL', totalEggsCollected: 10, goodSalableEggs: 10, crackedEggs: 0, brokenSpoiledEggs: 0, henDayProductionPct: '20.00', openingLiveHens: 50 },
      ],
    });
    const avg = Number(payload.eggs.avgHenDayPct);
    // Hens-weighted: (80*5000 + 20*50) / 5050 ≈ 79.41 — an unweighted average would be 50.00.
    expect(avg).toBeGreaterThan(79);
    expect(avg).toBeLessThan(80);
  });
});

describe('liquidity windowOf sign convention (audit 3.2)', () => {
  const src = read('src/lib/queries/liquidity.ts');

  it('treats a negative daysToDue as overdue, bucketed immediately', () => {
    // daysToDue is dueDate − asOf: negative = already overdue.
    const fn = src.match(/function windowOf[\s\S]*?\n\}/)![0];
    expect(fn).toMatch(/daysToDue\s*<=\s*0/);
    // The old inverted branch negated the value before comparing.
    expect(fn).not.toMatch(/const ahead\s*=\s*-daysToDue/);
  });

  it('divides burn by the fixed six-month window, not by the months that had spend', () => {
    expect(src).toMatch(/const windowMonths\s*=\s*6/);
    expect(src).toMatch(/burnTotal\.div\(windowMonths\)/);
    expect(src).not.toMatch(/burnTotal\.div\(monthsObserved\)/);
  });

  it('colours an overdue payable red (negative), not one still in the future', () => {
    const page = read('src/app/(dashboard)/dashboard/liquidity/page.tsx');
    expect(page).toMatch(/p\.daysToDue\s*<\s*0/);
    expect(page).not.toMatch(/p\.daysToDue\s*>\s*0\s*\n?\s*\?\s*'font-bold text-cfo-red'/);
  });
});

describe('farm valuation is not silently zero (audit 3.3)', () => {
  it('readFarmValuation reports unavailability instead of swallowing the error', () => {
    const src = read('src/services/valuation-engine.ts');
    const fn = bodyOf(src, 'readFarmValuation');
    expect(fn).toContain('unavailable = true');
    expect(fn).toMatch(/catch\s*\(/);
    expect(fn).toContain('unavailableReason');
  });

  it('the control center flags the card unavailable when the engine read failed', () => {
    const cc = read('src/lib/queries/control-center.ts');
    expect(cc).toMatch(/payload\.farmValuation\.unavailable/);
  });
});

describe('egg collection cannot post at zero cost (audit 3.4)', () => {
  const src = read('src/services/poultry-mutations.ts');

  it('refuses a zero laying cost with a remedy', () => {
    expect(src).toMatch(/layingCostNgn\.lte\(0\)/);
    expect(src).toMatch(/would move the eggs into stock at ₦0\.00/);
  });

  it('posts no journal when the transfer has no legs', () => {
    expect(src).toMatch(/transfer\.legs\.length\s*>\s*0/);
  });
});

describe('farm input movements all post a journal (audit 3.6)', () => {
  const src = read('src/services/poultry-mutations.ts');

  it('releases are valued at moving average, not added at cost', () => {
    expect(src).toMatch(/const releases\s*=/);
    expect(src).toMatch(/prevValue\.div\(prevQty\)/);
  });

  it('no longer gates the journal behind PURCHASE_RECEIPT alone', () => {
    // The old shape: a single `if (t.txType === 'PURCHASE_RECEIPT') { …postJournal… }`
    // after which every other type fell through with journalRef = null.
    const fn = src.match(/export async function approveFarmInputTransaction[\s\S]*?\n\}/)![0];
    expect(fn).toMatch(/if\s*\(releases\)/);
    expect(fn).toMatch(/MILLING_FEED_OUTPUT/);
  });
});

// ---------------------------------------------------------------------------
//  Pillar 4 — security & races
// ---------------------------------------------------------------------------

describe('dual control on farm approvals (audit 4.7)', () => {
  it('the same officer cannot approve their own document', () => {
    const d = decideDualControl({ role: 'FARM_MANAGER', actorId: 'u1', capturedById: 'u1' });
    expect(d.allow).toBe(false);
    if (!d.allow) expect(d.code).toBe('SELF_APPROVAL_NOT_PERMITTED');
  });

  it('a director self-approval requires a real justification', () => {
    const short = decideDualControl({ role: 'DIRECTOR', actorId: 'u1', capturedById: 'u1', justification: 'ok' });
    expect(short.allow).toBe(false);
    const good = decideDualControl({
      role: 'DIRECTOR', actorId: 'u1', capturedById: 'u1',
      justification: 'x'.repeat(MIN_SELF_APPROVAL_REASON),
    });
    expect(good.allow).toBe(true);
  });

  it('every farm approval mutation calls assertDualControl', () => {
    const src = read('src/services/poultry-mutations.ts');
    for (const fn of [
      'approveFlockIntake',
      'approveDailyFlockLog',
      'approveEggCollection',
      'approveFarmInputTransaction',
      'approveFarmSaleOrder',
    ]) {
      const body = src.match(new RegExp(`export async function ${fn}\\([\\s\\S]*?\\n\\}`))![0];
      expect(body, `${fn} must enforce dual control`).toContain('assertDualControl');
    }
  });

  it('the farm approval buttons can record a self-approval justification', () => {
    const btn = read('src/components/ui/ActionButton.tsx');
    expect(btn).toContain('selfCaptured');
    expect(btn).toContain('selfApprovalReason');
  });
});

describe('reference allocation is transaction-scoped (audit 4.3)', () => {
  it('allocateRef takes an advisory lock before reading the max', () => {
    const src = read('src/lib/ref-sequence.ts');
    expect(src).toContain('pg_advisory_xact_lock');
    expect(src).toMatch(/MAX\(CAST\(RIGHT\(/);
    expect(src).toMatch(/\$executeRawUnsafe/);
  });

  it('every allocateRef call sits inside a $transaction (lock is released at COMMIT)', () => {
    // The advisory lock is released when the transaction commits, so an
    // allocate-only call hands the same number to the next caller. Each call
    // site must allocate AND insert inside one transaction.
    for (const rel of [
      'src/actions/factory.ts',
      'src/actions/finance.ts',
      'src/actions/treasury.ts',
      'src/actions/procurement.ts',
      'src/actions/admin.ts',
      'src/actions/farm.ts',
    ]) {
      const src = read(rel);
      const calls = [...src.matchAll(/allocateRef\(/g)];
      expect(calls.length, `${rel} should allocate at least one reference`).toBeGreaterThan(0);
      for (const call of calls) {
        const before = src.slice(0, call.index ?? 0);
        // The nearest enclosing transaction opens after the last top-level
        // `export async function` and before this call.
        const lastFn = before.lastIndexOf('export async function');
        const seg = before.slice(lastFn);
        expect(seg, `${rel}: allocateRef must be inside a db.$transaction block`).toMatch(/\$transaction\(/);
      }
    }
  });

  it('no action allocates a reference from count() outside a transaction', () => {
    for (const rel of [
      'src/actions/factory.ts',
      'src/actions/finance.ts',
      'src/actions/treasury.ts',
      'src/actions/procurement.ts',
      'src/actions/admin.ts',
      'src/actions/farm.ts',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must not build a ref from count() + 1`).not.toMatch(
        /padStart\(\s*\d+\s*,\s*'0'\s*\)/,
      );
      expect(src).toContain('allocateRef');
    }
  });
});

describe('approvals lock their row before deciding (audit 4.2)', () => {
  const src = read('src/actions/finance.ts');

  it('decideExpenseAction takes FOR UPDATE on expenses', () => {
    const body = src.match(/export async function decideExpenseAction[\s\S]*?\n\}/)![0];
    expect(body).toMatch(/FOR UPDATE/);
    expect(body).toMatch(/public\.expenses/);
  });

  it('decideTicketAction takes FOR UPDATE on approval_tickets', () => {
    const body = src.match(/export async function decideTicketAction[\s\S]*?\n\}/)![0];
    expect(body).toMatch(/FOR UPDATE/);
    expect(body).toMatch(/public\.approval_tickets/);
  });
});

describe('CRUD service reads inside the lock (audit 4.4)', () => {
  const src = read('src/lib/crud/service.ts');

  it('no longer reads the record before the transaction', () => {
    // A standalone pre-transaction delegate reader must not exist (the comment
    // may still name it).
    expect(src).not.toMatch(/const delegateFor\s*=/);
    for (const fn of ['updateRecord', 'retireRecord']) {
      const body = bodyOf(src, fn);
      const lockAt = body.indexOf('FOR UPDATE');
      const readAt = body.indexOf('findUniqueOrThrow');
      expect(lockAt, `${fn} must lock before reading`).toBeGreaterThan(-1);
      expect(readAt, `${fn} must read after the lock`).toBeGreaterThan(lockAt);
    }
  });

  it('re-checks the permission inside the service', () => {
    expect(src).toContain('assertPermission(entity, session)');
  });
});

describe('farm actions enforce site scope (audit 4.5)', () => {
  it('every farm mutation asserts scope before mutating', () => {
    const src = read('src/actions/farm.ts');
    for (const call of ['assertFarmSiteAccess', 'assertFlockAccess', 'assertPenLogAccess', 'assertInputItemAccess', 'assertInputTxAccess']) {
      expect(src, `${call} must be used`).toContain(call);
    }
    const approve = src.match(/export async function approveDailyLogAction[\s\S]*?\n\}/)![0];
    expect(approve).toContain('assertPenLogAccess');
  });

  it('the report generator validates the submitted site against scope', () => {
    const src = read('src/actions/farm-report.ts');
    expect(src).toContain('resolveFarmScope');
    expect(src).toContain('scopeIncludes');
  });

  it('the archive list and detail are scoped, and the page no longer voids siteWhere', () => {
    const q = read('src/lib/queries/farm-daily-report.ts');
    expect(q).toMatch(/getFarmDailyReports\(limit = 60, siteIds/);
    expect(q).toMatch(/getFarmDailyReport\(id: string, siteIds/);
    const page = read('src/app/(dashboard)/farm/daily-report/page.tsx');
    expect(page).not.toMatch(/void siteWhere/);
    expect(page).toMatch(/getFarmDailyReports\(60, archiveScope\)/);
  });

  it('the PDF route scopes by the caller’s sites', () => {
    const rt = read('src/app/api/pdf/farm-daily-report/[id]/route.tsx');
    expect(rt).toContain('resolveFarmScope');
    expect(rt).toMatch(/scope\.allSites \? null : scope\.siteIds/);
  });
});

describe('blind count is a state, not a role (audit 4.1)', () => {
  const page = read('src/app/(dashboard)/inventory/stock-counts/page.tsx');

  it('uses the shared, fail-closed visibility check', () => {
    expect(page).toContain('operationsBalanceVisibility');
    expect(page).not.toMatch(/isBlind\s*=\s*session\.role\s*===\s*'OPERATIONS_STAFF'/);
    expect(page).toMatch(/visibility !== 'visible'/);
  });
});

describe('session version revokes rotated passwords (audit 4.6)', () => {
  it('the token carries a sessionVersion and auth rejects a mismatch', () => {
    expect(read('src/lib/session-token.ts')).toContain('sessionVersion');
    const auth = read('src/lib/auth.ts');
    expect(auth).toMatch(/cookieVersion !== \(user\.sessionVersion/);
    expect(auth).toMatch(/sessionVersion: \{ increment: 1 \}/);
  });

  it('both password-change paths bump the version', () => {
    const src = read('src/actions/auth-actions.ts');
    const bumps = src.match(/nextSessionVersion/g) ?? [];
    expect(bumps.length).toBeGreaterThanOrEqual(3);
  });
});

describe('operator-facing error text (audit 1.5)', () => {
  it('keeps a coded control refusal verbatim', () => {
    expect(describeActionError(new Error('SELF_APPROVAL_NOT_PERMITTED: You captured this document, so you cannot approve it.')))
      .toBe('You captured this document, so you cannot approve it.');
  });

  it('never echoes a raw driver message', () => {
    expect(describeActionError(new Error('ERROR: relation "public.flock_batches" does not exist')))
      .toBe('The action failed. Nothing was saved.');
  });

  it('strips the Next digest line', () => {
    const text = describeActionError(new Error('FORBIDDEN: po.approve\nDigest: abc123'));
    expect(text).toContain('do not have permission');
    expect(text).not.toContain('Digest');
  });

  it('maps an expired session to a plain sentence', () => {
    expect(describeActionError(new Error('UNAUTHENTICATED'))).toContain('session has expired');
  });

  it('unwraps every code the application actually raises', () => {
    for (const code of [
      'SELF_APPROVAL_NOT_PERMITTED', 'JUSTIFICATION_REQUIRED', 'WITHDRAWAL_LOCK',
      'HOUSE_CODE_TAKEN', 'ITEM_CODE_TAKEN', 'SITE_CODE_TAKEN',
    ]) {
      expect(describeActionError(new Error(`${code}: the sentence`)), code).toBe('the sentence');
    }
  });
});

// ---------------------------------------------------------------------------
//  Pillar 1 — communication gaps
// ---------------------------------------------------------------------------

describe('CSV export guards against formula injection (audit 1.1)', () => {
  const src = read('src/components/ui/DataTableShell.tsx');

  it('prefixes a leading = + - @ with an apostrophe and quotes every cell', () => {
    expect(src).toMatch(/\^\[\\s\\u0000-\\u001f\]\*\[=\+\\-@\]/);
    expect(src).toContain("`'${");
  });
});

describe('mobile nav badge omission matches the sidebar (audit 1.2)', () => {
  const src = read('src/components/layout/MobileBottomNav.tsx');

  it('only attaches a count when the href is tracked', () => {
    // The `?? null` fallback is only reachable INSIDE the hasOwnProperty guard —
    // an untracked href renders no badge at all, as the Sidebar does.
    expect(src).toMatch(
      /Object\.prototype\.hasOwnProperty\.call\(counts, item\.href\)[\s\S]{0,80}counts\[item\.href\] \?\? null/,
    );
  });

  it('the farm sheet reaches the daily report', () => {
    expect(src).toContain("href: '/farm/daily-report'");
  });
});

describe('navigation parity (audit 1.3 / 1.4)', () => {
  it('the palette offers the farm daily report and the farm records console', () => {
    const src = read('src/components/ui/CommandPalette.tsx');
    expect(src).toContain('/farm/daily-report');
    expect(src).toContain('/dashboard/executive/farm-records');
  });

  it('the nav manifest carries the farm records console', () => {
    const src = read('src/lib/nav.ts');
    expect(src).toContain("href: '/dashboard/executive/farm-records'");
  });
});
