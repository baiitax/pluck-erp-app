/**
 * ============================================================================
 *  FEED MILLING + AVCO — the pure maths and the approval invariants
 *  ----------------------------------------------------------------------------
 *  A milling run converts raw ingredients (a store-item AVCO release) into
 *  finished feed (one receipt at the total absorbed cost). These tests pin:
 *
 *    - AVCO release/rolling-average arithmetic, including the zero-stock guard
 *    - `planMillingBatch`: total cost, loss KG, unit cost, impossible input
 *    - the journal: Dr 1440 total = Cr 1440 ingredient + Cr 1110 direct
 *    - the mutation's behavioural invariants (dual control, lock-then-read,
 *      PENDING-only, one output receipt, audit rows)
 * ============================================================================
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  avcoAfterMovement,
  avcoReleaseValue,
  avcoState,
  millingRunJournalLegs,
  planMillingBatch,
} from '@/services/poultry-engine';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const mutations = read('src/services/poultry-mutations.ts');

function bodyOf(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}`);
  if (start === -1) throw new Error(`not found: ${name}`);
  const next = src.indexOf('\nexport ', start + 1);
  return src.slice(start, next === -1 ? src.length : next);
}

const n = (d: { toString(): string }) => Number(d.toString());

describe('AVCO (moving average) arithmetic', () => {
  it('derives the average from quantity and carrying value', () => {
    const s = avcoState('400', '180000');
    expect(n(s.avgCost)).toBe(450);
    expect(avcoState('0', '0').avgCost.toString()).toBe('0');
  });

  it('values a release at the average, to the kobo', () => {
    expect(avcoReleaseValue('300', '100000', '120').toFixed(2)).toBe('40000.00');
    // 100000 / 300 = 333.3333… × 70 = 23,333.33 (kobo-rounded)
    expect(avcoReleaseValue('300', '100000', '70').toFixed(2)).toBe('23333.33');
  });

  it('values a release from an empty store at zero rather than NaN', () => {
    expect(avcoReleaseValue('0', '0', '50').toFixed(2)).toBe('0.00');
  });

  it('rolls the average forward after receipts and releases', () => {
    // receive 100 kg @ 1000 = 100,000, then release 40 kg
    const afterIn = avcoAfterMovement('0', '0', '100', '100000');
    expect(n(afterIn.avgCost)).toBe(1000);
    const afterOut = avcoAfterMovement(afterIn.qty, afterIn.value, '-40', '-40000');
    expect(n(afterOut.qty)).toBe(60);
    expect(n(afterOut.value)).toBe(60000);
    expect(n(afterOut.avgCost)).toBe(1000);
  });

  it('never lets the carrying value go negative', () => {
    const s = avcoAfterMovement('10', '5000', '-10', '-9000');
    expect(n(s.value)).toBe(0);
    expect(n(s.qty)).toBe(0);
    expect(n(s.avgCost)).toBe(0);
  });
});

describe('planMillingBatch', () => {
  it('absorbs ingredient AVCO + direct cost into the finished-feed unit cost', () => {
    const plan = planMillingBatch({
      totalInputKg: '1000',
      ingredientValueNgn: '480000',
      directCostNgn: '20000',
      outputKg: '950',
    });
    expect(plan.totalBatchCostNgn.toFixed(2)).toBe('500000.00');
    expect(n(plan.lossKg)).toBe(50);
    expect(plan.outputUnitCostNgn.toFixed(4)).toBe('526.3158');
  });

  it('a zero direct cost leaves the ingredient value alone', () => {
    const plan = planMillingBatch({ totalInputKg: '100', ingredientValueNgn: '45000', directCostNgn: '0', outputKg: '96' });
    expect(plan.totalBatchCostNgn.toFixed(2)).toBe('45000.00');
    expect(n(plan.lossKg)).toBe(4);
  });

  it('refuses impossible masses before any row is written', () => {
    const base = { ingredientValueNgn: '1000', directCostNgn: '0' };
    expect(() => planMillingBatch({ ...base, totalInputKg: '1000', outputKg: '1001' })).toThrow(/cannot exceed/);
    expect(() => planMillingBatch({ ...base, totalInputKg: '1000', outputKg: '0' })).toThrow(/positive finished-feed/);
    expect(() => planMillingBatch({ ...base, totalInputKg: '0', outputKg: '10' })).toThrow(/positive input mass/);
  });

  it('the loss percentage the run stores equals input − output', () => {
    const plan = planMillingBatch({ totalInputKg: '250', ingredientValueNgn: '100000', directCostNgn: '5000', outputKg: '240' });
    expect(n(plan.lossKg)).toBe(10);
    expect(n(plan.lossKg) / n(plan.totalInputKg)).toBeCloseTo(0.04, 6);
  });
});

describe('millingRunJournalLegs', () => {
  it('debits the finished feed at total cost against ingredient + direct credits', () => {
    const legs = millingRunJournalLegs({
      runRef: 'FMT-2026-0001',
      totalBatchCostNgn: '500000',
      ingredientValueNgn: '480000',
      directCostNgn: '20000',
    });
    const sum = (side: string) => legs.filter((l) => l.side === side).reduce((a, l) => a + Number(l.amountNgn), 0);
    expect(sum('DEBIT')).toBe(500000);
    expect(sum('CREDIT')).toBe(500000);
    expect(legs.find((l) => l.side === 'DEBIT')!.glCode).toBe('1440');
    // credits: 4800→1440 ingredient, 1110 direct
    expect(legs.filter((l) => l.side === 'CREDIT').map((l) => l.glCode).sort()).toEqual(['1110', '1440']);
  });

  it('omits the 1110 cash leg when direct cost is zero', () => {
    const legs = millingRunJournalLegs({
      runRef: 'FMT-2026-0002', totalBatchCostNgn: '480000', ingredientValueNgn: '480000', directCostNgn: '0',
    });
    expect(legs).toHaveLength(2);
    expect(legs.some((l) => l.glCode === '1110')).toBe(false);
    expect(legs.every((l) => l.glCode === '1440')).toBe(true);
  });

  it('every leg carries the run reference in its memo for traceability', () => {
    const legs = millingRunJournalLegs({ runRef: 'FMT-X', totalBatchCostNgn: '1', ingredientValueNgn: '1', directCostNgn: '0' });
    for (const l of legs) expect(l.memo).toContain('FMT-X');
  });
});

describe('approveFeedMillingRun invariants', () => {
  const body = bodyOf(mutations, 'approveFeedMillingRun');

  it('asserts dual control — the approver cannot be the raiser', () => {
    expect(body).toContain('assertDualControl');
  });

  it('locks the run before reading it (lockRow → FOR UPDATE)', () => {
    const lockAt = body.indexOf('lockRow(');
    const readAt = body.indexOf('findUnique');
    expect(lockAt).toBeGreaterThan(-1);
    expect(readAt).toBeGreaterThan(lockAt);
    // The helper is what emits the FOR UPDATE clause.
    expect(mutations).toMatch(/FOR UPDATE/);
  });

  it('refuses a run that is not PENDING', () => {
    expect(body).toMatch(/status !== 'PENDING'|status\s*!==\s*'PENDING'/);
  });

  it('relieves the ingredient issues at AVCO and receives ONE finished-feed output', () => {
    expect(body).toContain('MILLING_INGREDIENT_ISSUE');
    expect(body).toContain('MILLING_FEED_OUTPUT');
    expect(body).toMatch(/avcoReleaseValue|avcoAfterMovement/);
    expect(body).toContain('planMillingBatch');
    expect(body).toContain('millingRunJournalLegs');
  });

  it('runs Serializable with the standard timeout and audits the approval', () => {
    expect(body).toMatch(/isolationLevel:\s*'Serializable'/);
    expect(body).toContain("action: 'APPROVE'");
    expect(body).toContain('FEED_MILLING_RUN');
  });
});

describe('rejectFeedMillingRun invariants', () => {
  const body = bodyOf(mutations, 'rejectFeedMillingRun');

  it('requires a real reason and stores it on the run', () => {
    expect(body).toMatch(/reason/);
    expect(body).toContain('REJECTED: ');
    expect(body).toMatch(/length\s*<\s*3/);
  });

  it('cancels the pending ingredient issues and audits the rejection', () => {
    // Cancels by the run FK, every PENDING input transaction (the ingredient
    // issues are the only rows a run creates).
    expect(body).toMatch(/status: 'CANCELLED'/);
    expect(body).toContain('millingRunId: run.id');
    expect(body).toContain('FEED_MILLING_RUN');
    expect(body).toContain("action: 'REJECT'");
  });

  it('runs Serializable', () => {
    expect(body).toMatch(/isolationLevel:\s*'Serializable'/);
  });
});

describe('milling queue wiring', () => {
  it('the farm house shows the milling approval queue and the feed-vet page shows reasons', () => {
    expect(read('src/components/farm/FarmHouseBody.tsx')).toContain('pendingMillingRuns');
    const vet = read('src/app/(dashboard)/farm/feed-vet/page.tsx');
    expect(vet).toContain('millingRuns');
    expect(vet).toContain('REJECTED: ');
  });

  it('the actions exist and are scoped to the caller’s sites', () => {
    const actions = read('src/actions/farm.ts');
    expect(actions).toContain('approveFeedMillingRunAction');
    expect(actions).toContain('rejectFeedMillingRunAction');
    expect(read('src/lib/farm-action-scope.ts')).toContain('assertMillingRunAccess');
  });

  it('the milling run table is in the lockRow union so FOR UPDATE can reach it', () => {
    expect(mutations).toMatch(/'feed_milling_runs'/);
  });
});

describe('farm expense reclassification (unassigned-site cure)', () => {
  const reclass = read('src/services/farm-expense-reclass.ts');

  it('is DIRECTOR/CFO only and refuses an already-attributed row', () => {
    expect(reclass).toContain("actor.role !== 'DIRECTOR'");
    expect(reclass).toContain("division !== 'POULTRY_FARM' || r.farmSiteId !== null");
  });

  it('locks the rows, writes before/after audit and changes only the site', () => {
    expect(reclass).toContain('FOR UPDATE');
    expect(reclass).toContain('RECLASSIFY_FARM_SITE');
    expect(reclass).toMatch(/before: \{ farmSiteId: null/);
    expect(reclass).toMatch(/after: \{ farmSiteId: site\.id/);
  });

  it('is surfaced on the finance farm-house page', () => {
    const page = read('src/app/(dashboard)/finance/farm-house/page.tsx');
    expect(page).toContain('listUnassignedFarmExpenses');
    expect(page).toContain('reclassifyFarmExpensesAction');
  });
});

describe('createFeedMillingRun invariants (the draft that fills the queue)', () => {
  const body = bodyOf(mutations, 'createFeedMillingRun');
  const actions = read('src/actions/farm.ts');

  it('never moves stock or posts a journal on capture — only the approver may', () => {
    expect(body).not.toContain('postJournal');
    expect(body).not.toContain('millingRunJournalLegs');
    expect(body).not.toContain('carryingValueNgn: toMoneyString(next');
  });

  it('creates one PENDING MILLING_INGREDIENT_ISSUE line per ingredient, linked by millingRunId', () => {
    expect(body).toContain('MILLING_INGREDIENT_ISSUE');
    expect(body).toContain('millingRunId: run.id');
    expect(body).toContain("status: 'PENDING'");
  });

  it('refuses impossible masses, wrong categories, cross-site items and over-issue before writing', () => {
    expect(body).toContain('planMillingBatch');
    expect(body).toContain("category !== 'FINISHED_FEED'");
    expect(body).toContain('belongs to a different farm site');
    expect(body).toContain('are on hand — the run issues');
    expect(body).toContain("unitOfMeasure.trim().toUpperCase() !== 'KG'");
  });

  it('locks every ingredient item and runs Serializable with an audit row', () => {
    expect(body.indexOf('lockRow')).toBeGreaterThan(-1);
    expect(body).toMatch(/isolationLevel:\s*'Serializable'/);
    expect(body).toContain("entityType: 'FEED_MILLING_RUN', entityId: run.id, action: 'CREATE'");
  });

  it('is reached through a farm.capture action that asserts site + item scope', () => {
    expect(actions).toContain('createMillingRunAction');
    const start = actions.indexOf('export async function createMillingRunAction');
    const actBody = actions.slice(start, actions.indexOf('\nexport ', start + 1));
    expect(actBody).toContain("guard('farm.capture'");
    expect(actBody).toContain('assertFarmSiteAccess');
    expect(actBody).toContain('assertInputItemAccess');
  });

  it('the feed-vet page renders the capture drawer', () => {
    expect(read('src/app/(dashboard)/farm/feed-vet/page.tsx')).toContain('NewMillingRunDrawer');
    expect(read('src/components/farm/FarmActionDrawers.tsx')).toContain('export function NewMillingRunDrawer');
  });
});
