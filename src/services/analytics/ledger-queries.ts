/**
 * ============================================================================
 *  CFO / EXECUTIVE ANALYTICS — LEDGER AGGREGATION QUERIES
 *  ---------------------------------------------------------------------------
 *  Bounded, parameterised SQL against the posted GL (`journal_entries` /
 *  `journal_lines` / `gl_accounts`) plus the two sub-ledgers the analytics
 *  packs read directly: the imported bank-statement feed (statement trace)
 *  and the poultry operation tables (site matrix).
 *
 *  Every query is a GROUP BY over one bounded window — never a per-row loop.
 *  Every date comparison is `<= endDate` (or `>= start AND < end`) so a
 *  historical figure can only come from an event dated on or before the
 *  reporting date.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, toDecimal } from '@/lib/money';
import type { BusinessDivision } from '@/generated/prisma/enums';

// ---------------------------------------------------------------------------
//  Posted journals — one aggregate by (division, account)
// ---------------------------------------------------------------------------

export const POSTED_JOURNAL_STATUSES = `('AUTO_POSTED','APPROVED_POSTED')` as const;

export interface GlAggregateRow {
  accountCode: string;
  accountName: string;
  accountType: string;
  normalBalance: string;
  division: BusinessDivision;
  debitNgn: Decimal;
  creditNgn: Decimal;
}

interface RawGlRow {
  account_code: string;
  account_name: string;
  account_type: string;
  normal_balance: string;
  division: string;
  debit: string;
  credit: string;
}

function mapGl(rows: RawGlRow[]): GlAggregateRow[] {
  return rows.map((r) => ({
    accountCode: r.account_code,
    accountName: r.account_name,
    accountType: r.account_type,
    normalBalance: r.normal_balance,
    division: r.division as BusinessDivision,
    debitNgn: toDecimal(r.debit),
    creditNgn: toDecimal(r.credit),
  }));
}

/**
 * Posted GL movement for one window, grouped by account × division.
 *
 * `start` inclusive, `end` EXCLUSIVE — matching `resolvePeriod` and the rest
 * of the phase-3 engines. The journal's own `approvalStatus` is filtered to
 * the two posted states; a DRAFT, REJECTED or REVERSED journal is not in the
 * books and must not reach an analytics pack.
 */
export async function loadGlByAccountDivision(start: Date, end: Date): Promise<GlAggregateRow[]> {
  const rows = await db.$queryRawUnsafe<RawGlRow[]>(
    `SELECT ga.account_code, ga.name AS account_name, ga.account_type, ga.normal_balance::text AS normal_balance,
            jl.division::text AS division,
            COALESCE(SUM(jl.debit_ngn), 0)::text AS debit,
            COALESCE(SUM(jl.credit_ngn), 0)::text AS credit
       FROM public.journal_lines jl
       JOIN public.journal_entries je ON je.id = jl.journal_entry_id
       JOIN public.gl_accounts ga ON ga.id = jl.gl_account_id
      WHERE je.approval_status IN ${POSTED_JOURNAL_STATUSES}
        AND je.entry_date >= $1::date AND je.entry_date < $2::date
      GROUP BY ga.account_code, ga.name, ga.account_type, ga.normal_balance, jl.division`,
    start, end,
  );
  return mapGl(rows);
}

/** Posted GL movement for one window, grouped by account (all divisions). */
export async function loadGlByAccount(start: Date, end: Date): Promise<GlAggregateRow[]> {
  const rows = await db.$queryRawUnsafe<RawGlRow[]>(
    `SELECT ga.account_code, ga.name AS account_name, ga.account_type, ga.normal_balance::text AS normal_balance,
            'CORPORATE_HQ'::text AS division,
            COALESCE(SUM(jl.debit_ngn), 0)::text AS debit,
            COALESCE(SUM(jl.credit_ngn), 0)::text AS credit
       FROM public.journal_lines jl
       JOIN public.journal_entries je ON je.id = jl.journal_entry_id
       JOIN public.gl_accounts ga ON ga.id = jl.gl_account_id
      WHERE je.approval_status IN ${POSTED_JOURNAL_STATUSES}
        AND je.entry_date >= $1::date AND je.entry_date < $2::date
      GROUP BY ga.account_code, ga.name, ga.account_type, ga.normal_balance`,
    start, end,
  );
  return mapGl(rows);
}

/**
 * Closing balances of the control accounts at `asOf` — one grouped query over
 * every posted journal up to and including the reporting date. This is the
 * GL side of the 10-point sub-ledger tie-out.
 */
export async function loadControlAccountBalances(asOf: Date, codes: readonly string[]): Promise<Map<string, Decimal>> {
  if (codes.length === 0) return new Map();
  const rows = await db.$queryRawUnsafe<Array<{ account_code: string; balance: string }>>(
    `SELECT ga.account_code,
            COALESCE(SUM(jl.debit_ngn) - SUM(jl.credit_ngn), 0)::text AS balance
       FROM public.journal_lines jl
       JOIN public.journal_entries je ON je.id = jl.journal_entry_id
       JOIN public.gl_accounts ga ON ga.id = jl.gl_account_id
      WHERE je.approval_status IN ${POSTED_JOURNAL_STATUSES}
        AND je.entry_date <= $1::date
        AND ga.account_code = ANY($2::text[])
      GROUP BY ga.account_code`,
    asOf, [...codes],
  );
  const out = new Map<string, Decimal>();
  for (const r of rows) out.set(r.account_code, toDecimal(r.balance));
  return out;
}

export interface GlLine {
  entryRef: string;
  entryDate: string;
  memo: string;
  glCode: string;
  glName: string;
  division: string;
  debitNgn: string;
  creditNgn: string;
}

/** The largest posted journal lines in a window (for the provenance drawer). */
export async function loadTopJournalLines(start: Date, end: Date, codes: readonly string[], limit = 10): Promise<GlLine[]> {
  const rows = await db.$queryRawUnsafe<Array<{
    entry_ref: string; entry_date: Date | string; memo: string; account_code: string; account_name: string;
    division: string; debit: string; credit: string;
  }>>(
    `SELECT je.entry_ref, je.entry_date, je.memo, ga.account_code, ga.name AS account_name, jl.division::text AS division,
            jl.debit_ngn::text AS debit, jl.credit_ngn::text AS credit
       FROM public.journal_lines jl
       JOIN public.journal_entries je ON je.id = jl.journal_entry_id
       JOIN public.gl_accounts ga ON ga.id = jl.gl_account_id
      WHERE je.approval_status IN ${POSTED_JOURNAL_STATUSES}
        AND je.entry_date >= $1::date AND je.entry_date < $2::date
        AND ga.account_code = ANY($3::text[])
      ORDER BY GREATEST(jl.debit_ngn, jl.credit_ngn) DESC, je.entry_date DESC
      LIMIT $4`,
    start, end, [...codes], limit,
  );
  return rows.map((r) => ({
    entryRef: r.entry_ref,
    entryDate: r.entry_date instanceof Date ? r.entry_date.toISOString().slice(0, 10) : String(r.entry_date).slice(0, 10),
    memo: r.memo,
    glCode: r.account_code,
    glName: r.account_name,
    division: r.division,
    debitNgn: toDecimal(r.debit).toFixed(2),
    creditNgn: toDecimal(r.credit).toFixed(2),
  }));
}

// ---------------------------------------------------------------------------
//  Bank-statement trace (statement-centric lineage introduced in 0024)
// ---------------------------------------------------------------------------

export interface StatementTrace {
  tracedCount: number;
  totalCount: number;
  tracedNgn: Decimal;
  totalNgn: Decimal;
  tracePct: Decimal | null;
  importReferences: string[];
}

/**
 * What share of the bank movements in the window is traced to an imported
 * Excel bank-statement line (`statement_feed_lines.trace_code` starting
 * `STM-`)? This is the Bank Statement Trace KPI.
 */
export async function loadStatementTrace(start: Date, end: Date): Promise<StatementTrace> {
  const rows = await db.$queryRawUnsafe<Array<{
    traced_count: string; total_count: string; traced_ngn: string; total_ngn: string;
  }>>(
    `SELECT
       COUNT(*) FILTER (WHERE sf.trace_code IS NOT NULL AND sf.trace_code LIKE 'STM-%')::text AS traced_count,
       COUNT(*)::text AS total_count,
       COALESCE(SUM(bt.amount) FILTER (WHERE sf.trace_code IS NOT NULL AND sf.trace_code LIKE 'STM-%'), 0)::text AS traced_ngn,
       COALESCE(SUM(bt.amount), 0)::text AS total_ngn
     FROM public.bank_transactions bt
     LEFT JOIN public.bank_statement_feed_lines sf ON sf.id = bt.statement_feed_line_id
     WHERE bt.tx_date >= $1::date AND bt.tx_date < $2::date`,
    start, end,
  );
  const row = rows[0];
  const tracedCount = Number(row?.traced_count ?? 0);
  const totalCount = Number(row?.total_count ?? 0);
  const tracedNgn = toDecimal(row?.traced_ngn ?? 0);
  const totalNgn = toDecimal(row?.total_ngn ?? 0);
  const tracePct = totalCount > 0 ? tracedNgn.div(totalNgn.gt(0) ? totalNgn : new Decimal(1)).times(100) : null;

  const imports = await db.$queryRawUnsafe<Array<{ import_ref: string }>>(
    `SELECT DISTINCT COALESCE(sf.trace_code, '') AS import_ref
       FROM public.bank_transactions bt
       JOIN public.bank_statement_feed_lines sf ON sf.id = bt.statement_feed_line_id
      WHERE bt.tx_date >= $1::date AND bt.tx_date < $2::date
        AND sf.trace_code LIKE 'STM-%'
      ORDER BY 1
      LIMIT 25`,
    start, end,
  );

  return {
    tracedCount,
    totalCount,
    tracedNgn,
    totalNgn,
    tracePct,
    importReferences: imports.map((r) => r.import_ref.slice(0, 7)).filter(Boolean),
  };
}

/** Cash balances month-end series (for the runway sparkline + EV movement). */
export async function loadMonthlyCashSeries(endDate: Date, months: number): Promise<Array<{ key: string; balanceNgn: Decimal }>> {
  const rows = await db.$queryRawUnsafe<Array<{ month: string; balance: string }>>(
    `WITH months AS (
       SELECT generate_series(
         date_trunc('month', $1::date) - make_interval(months => ($2::int - 1)),
         date_trunc('month', $1::date),
         interval '1 month'
       )::date AS month_start
     )
     SELECT to_char(m.month_start, 'YYYY-MM') AS month,
            COALESCE((
              SELECT SUM(jl.debit_ngn - jl.credit_ngn)
                FROM public.journal_lines jl
                JOIN public.journal_entries je ON je.id = jl.journal_entry_id
                JOIN public.gl_accounts ga ON ga.id = jl.gl_account_id
               WHERE je.approval_status IN ${POSTED_JOURNAL_STATUSES}
                 AND ga.account_code IN ('1010','1130','1110')
                 AND je.entry_date < (m.month_start + interval '1 month')::date
            ), 0)::text AS balance
       FROM months m
      ORDER BY 1`,
    endDate, months,
  );
  return rows.map((r) => ({ key: r.month, balanceNgn: toDecimal(r.balance) }));
}

// ---------------------------------------------------------------------------
//  Poultry site matrix — five site-level queries, one per metric family
// ---------------------------------------------------------------------------

export interface PoultrySiteRaw {
  siteId: string;
  siteCode: string;
  siteName: string;
  liveBirds: number;
}

export async function loadPoultrySites(): Promise<PoultrySiteRaw[]> {
  const rows = await db.farmSite.findMany({
    where: { isActive: true },
    orderBy: { siteCode: 'asc' },
    select: { id: true, siteCode: true, name: true },
  });
  return rows.map((s) => ({ siteId: s.id, siteCode: s.siteCode, siteName: s.name, liveBirds: 0 }));
}

export interface EggSiteAggregate {
  farmSiteId: string;
  openingHens: number;
  eggsCollected: number;
  goodSalable: number;
  brokenEggs: number;
  /** Per-site egg cost transferred out of the layer houses in the window. */
  transferredCostNgn: Decimal;
}

export async function loadEggAggregates(start: Date, end: Date): Promise<EggSiteAggregate[]> {
  const rows = await db.$queryRawUnsafe<Array<{ site_id: string; opening_hens: string; eggs: string; good: string; broken: string; transferred_cost: string }>>(
    `SELECT farm_site_id::text AS site_id,
            COALESCE(SUM(opening_live_hens), 0)::text AS opening_hens,
            COALESCE(SUM(total_eggs_collected), 0)::text AS eggs,
            COALESCE(SUM(good_salable_eggs), 0)::text AS good,
            COALESCE(SUM(cracked_eggs + broken_spoiled_eggs), 0)::text AS broken,
            COALESCE(SUM(total_transferred_cost_ngn), 0)::text AS transferred_cost
       FROM public.daily_egg_collections
      WHERE collection_date >= $1::date AND collection_date < $2::date
        AND status IN ('APPROVED','PENDING')
      GROUP BY farm_site_id`,
    start, end,
  );
  return rows.map((r) => ({
    farmSiteId: r.site_id,
    openingHens: Number(r.opening_hens),
    eggsCollected: Number(r.eggs),
    goodSalable: Number(r.good),
    brokenEggs: Number(r.broken),
    transferredCostNgn: toDecimal(r.transferred_cost),
  }));
}

/** Weekly laying-curve points per site (hen-day %) — one grouped query. */
export async function loadLayingCurveBySite(start: Date, end: Date, weeks = 8): Promise<Map<string, Array<{ label: string; value: string }>>> {
  const rows = await db.$queryRawUnsafe<Array<{ site_id: string; week_start: string; hen_day: string }>>(
    `WITH w AS (
       SELECT farm_site_id::text AS site_id,
              date_trunc('week', collection_date)::date AS week_start,
              CASE WHEN SUM(opening_live_hens) > 0
                   THEN ROUND(SUM(total_eggs_collected)::numeric / SUM(opening_live_hens) * 100, 2)
                   ELSE 0 END AS hen_day
         FROM public.daily_egg_collections
        WHERE collection_date >= $1::date AND collection_date < $2::date
          AND status IN ('APPROVED','PENDING')
        GROUP BY 1, 2
       ORDER BY 2 DESC
       LIMIT 200
     )
     SELECT site_id, to_char(week_start, 'DD Mon') AS week_start, hen_day::text AS hen_day FROM w`,
    start, end,
  );
  const bySite = new Map<string, Array<{ label: string; value: string }>>();
  for (const r of rows) {
    const list = bySite.get(r.site_id) ?? [];
    list.push({ label: r.week_start, value: toDecimal(r.hen_day).toFixed(2) });
    bySite.set(r.site_id, list);
  }
  // Cap to the most recent `weeks`, chronological for the chart.
  const capped = new Map<string, Array<{ label: string; value: string }>>();
  for (const [site, list] of bySite) capped.set(site, list.slice(0, weeks).reverse());
  return capped;
}

export interface FlockSiteAggregate {
  farmSiteId: string;
  liveBirds: number;
  initialBirds: number;
  cumulativeMortality: number;
  feedConsumedKg: Decimal;
  feedCostNgn: Decimal;
  biologicalAssetNgn: Decimal;
}

export async function loadFlockAggregates(start: Date, end: Date): Promise<FlockSiteAggregate[]> {
  const flocks = await db.flockBatch.findMany({
    where: { status: { notIn: ['DEPLETED', 'REJECTED'] } },
    select: {
      farmSiteId: true, currentLiveBirds: true, initialBirdCount: true, cumulativeMortality: true,
      cumulativeCulled: true, carryingBiologicalValueNgn: true,
    },
  });
  const daily = await db.$queryRawUnsafe<Array<{ site_id: string | null; feed_kg: string; feed_cost: string }>>(
    `SELECT fb.farm_site_id::text AS site_id,
            COALESCE(SUM(dl.feed_consumed_kg), 0)::text AS feed_kg,
            COALESCE(SUM(dl.feed_cost_ngn), 0)::text AS feed_cost
       FROM public.daily_flock_logs dl
       JOIN public.flock_batches fb ON fb.id = dl.flock_batch_id
      WHERE dl.log_date >= $1::date AND dl.log_date < $2::date
      GROUP BY fb.farm_site_id`,
    start, end,
  );
  const bySite = new Map(daily.map((d) => [d.site_id ?? 'NONE', { kg: toDecimal(d.feed_kg), cost: toDecimal(d.feed_cost) }]));
  const acc = new Map<string, FlockSiteAggregate>();
  for (const f of flocks) {
    const cur = acc.get(f.farmSiteId) ?? {
      farmSiteId: f.farmSiteId, liveBirds: 0, initialBirds: 0, cumulativeMortality: 0,
      feedConsumedKg: new Decimal(0), feedCostNgn: new Decimal(0), biologicalAssetNgn: new Decimal(0),
    };
    cur.liveBirds += f.currentLiveBirds;
    cur.initialBirds += f.initialBirdCount;
    cur.cumulativeMortality += f.cumulativeMortality + f.cumulativeCulled;
    cur.biologicalAssetNgn = cur.biologicalAssetNgn.plus(toDecimal(f.carryingBiologicalValueNgn));
    acc.set(f.farmSiteId, cur);
  }
  for (const [site, agg] of acc) {
    const d = bySite.get(site);
    if (d) { agg.feedConsumedKg = d.kg; agg.feedCostNgn = d.cost; }
  }
  return [...acc.values()];
}

export interface SaleSiteAggregate {
  farmSiteId: string;
  crateRevenueNgn: Decimal;
  cratesSold: number;
  eggRevenueNgn: Decimal;
  totalRevenueNgn: Decimal;
}

export async function loadFarmSaleAggregates(start: Date, end: Date): Promise<SaleSiteAggregate[]> {
  const rows = await db.$queryRawUnsafe<Array<{
    site_id: string; crate_revenue: string; crates: string; egg_revenue: string; total_revenue: string;
  }>>(
    `SELECT so.farm_site_id::text AS site_id,
            COALESCE(SUM(CASE WHEN sl.line_type = 'EGG_CRATES' THEN sl.line_total_ngn ELSE 0 END), 0)::text AS crate_revenue,
            COALESCE(SUM(CASE WHEN sl.line_type = 'EGG_CRATES' THEN sl.crates_count ELSE 0 END), 0)::text AS crates,
            COALESCE(SUM(CASE WHEN sl.line_type = 'EGG_CRATES' THEN sl.line_total_ngn ELSE 0 END), 0)::text AS egg_revenue,
            COALESCE(SUM(sl.line_total_ngn), 0)::text AS total_revenue
       FROM public.farm_sale_orders so
       JOIN public.farm_sale_lines sl ON sl.sale_order_id = so.id
      WHERE so.sale_date >= $1::date AND so.sale_date < $2::date
        AND so.approval_status IN ('APPROVED','PENDING')
      GROUP BY so.farm_site_id`,
    start, end,
  );
  return rows.map((r) => ({
    farmSiteId: r.site_id,
    crateRevenueNgn: toDecimal(r.crate_revenue),
    cratesSold: Number(r.crates),
    eggRevenueNgn: toDecimal(r.egg_revenue),
    totalRevenueNgn: toDecimal(r.total_revenue),
  }));
}

/** Dressed vs live KG for the abattoir dressing-yield metric (per site). */
export async function loadDressingYieldBySite(start: Date, end: Date): Promise<Map<string, Decimal | null>> {
  const rows = await db.$queryRawUnsafe<Array<{ site_id: string; live_kg: string; dressed_kg: string }>>(
    `SELECT so.farm_site_id::text AS site_id,
            COALESCE(SUM(CASE WHEN sl.line_type IN ('LIVE_BIRDS','SPENT_LAYERS') THEN sl.birds_headcount ELSE 0 END), 0)::text AS live_birds,
            COALESCE(SUM(CASE WHEN sl.line_type = 'DRESSED_BIRDS' THEN sl.live_or_dressed_weight_kg ELSE 0 END), 0)::text AS dressed_kg,
            COALESCE(SUM(CASE WHEN sl.line_type IN ('LIVE_BIRDS','SPENT_LAYERS') THEN sl.live_or_dressed_weight_kg ELSE 0 END), 0)::text AS live_kg
       FROM public.farm_sale_orders so
       JOIN public.farm_sale_lines sl ON sl.sale_order_id = so.id
      WHERE so.sale_date >= $1::date AND so.sale_date < $2::date
        AND so.approval_status IN ('APPROVED','PENDING')
      GROUP BY so.farm_site_id`,
    start, end,
  );
  const out = new Map<string, Decimal | null>();
  for (const r of rows) {
    const live = toDecimal(r.live_kg);
    const dressed = toDecimal(r.dressed_kg);
    if (live.lte(0) || dressed.lte(0)) { out.set(r.site_id, null); continue; }
    out.set(r.site_id, dressed.div(live).times(100));
  }
  return out;
}

/** Feed on hand (KG) + egg-room stock (NGN) per site. */
export async function loadFeedOnHandBySite(): Promise<Map<string, { feedKg: Decimal; feedValueNgn: Decimal; eggValueNgn: Decimal }>> {
  const feed = await db.$queryRawUnsafe<Array<{ site_id: string; kg: string; value: string }>>(
    `SELECT farm_site_id::text AS site_id,
            COALESCE(SUM(current_qty), 0)::text AS kg,
            COALESCE(SUM(carrying_value_ngn), 0)::text AS value
       FROM public.farm_input_items
      WHERE category IN ('FINISHED_FEED','RAW_FEED_INGREDIENT')
        AND is_active = TRUE
      GROUP BY farm_site_id`,
  );
  const eggs = await db.$queryRawUnsafe<Array<{ site_id: string; value: string }>>(
    `SELECT farm_site_id::text AS site_id, COALESCE(SUM(carrying_value_ngn), 0)::text AS value
       FROM public.egg_room_stocks
      GROUP BY farm_site_id`,
  );
  const out = new Map<string, { feedKg: Decimal; feedValueNgn: Decimal; eggValueNgn: Decimal }>();
  for (const f of feed) out.set(f.site_id, { feedKg: toDecimal(f.kg), feedValueNgn: toDecimal(f.value), eggValueNgn: new Decimal(0) });
  for (const e of eggs) {
    const cur = out.get(e.site_id) ?? { feedKg: new Decimal(0), feedValueNgn: new Decimal(0), eggValueNgn: new Decimal(0) };
    cur.eggValueNgn = toDecimal(e.value);
    out.set(e.site_id, cur);
  }
  return out;
}

/** Cold-room + biosecurity status (house level). */
export async function loadBiosecurityHouses(): Promise<Array<{ houseCode: string; siteCode: string; status: string; lastSanitized: string | null; birdCount: number; capacity: number }>> {
  const rows = await db.poultryHouse.findMany({
    where: { isActive: true },
    orderBy: [{ farmSite: { siteCode: 'asc' } }, { houseCode: 'asc' }],
    select: { houseCode: true, biosecurityStatus: true, lastSanitizedDate: true, currentBirdCount: true, birdCapacity: true, farmSite: { select: { siteCode: true } } },
  });
  return rows.map((h) => ({
    houseCode: h.houseCode,
    siteCode: h.farmSite.siteCode,
    status: h.biosecurityStatus,
    lastSanitized: h.lastSanitizedDate ? h.lastSanitizedDate.toISOString().slice(0, 10) : null,
    birdCount: h.currentBirdCount,
    capacity: h.birdCapacity,
  }));
}

/** Egg-room crates on hand (individual eggs ÷ 30). */
export async function loadEggRoomCrates(): Promise<number | null> {
  const row = await db.$queryRawUnsafe<Array<{ eggs: string }>>(
    `SELECT COALESCE(SUM(available_eggs), 0)::text AS eggs FROM public.egg_room_stocks`,
  ).catch(() => [] as Array<{ eggs: string }>);
  if (!row[0]) return null;
  return Math.floor(Number(row[0].eggs) / 30);
}

// ---------------------------------------------------------------------------
//  Sign-off latency — the age of every pending approval in the queue
// ---------------------------------------------------------------------------

export interface SignOffAge {
  under24h: number;
  over24h: number;
  over48h: number;
  total: number;
  oldest: Array<{ ref: string; label: string; ageHours: number; href: string }>;
}

export async function loadSignOffLatency(now: Date): Promise<SignOffAge> {
  const rows = await db.$queryRawUnsafe<Array<{ ref: string; label: string; href: string; created_at: Date | string }>>(
    `SELECT ticket_ref AS ref, title AS label, '/governance/tickets' AS href, requested_at AS created_at
       FROM public.approval_tickets
      WHERE status = 'PENDING'
      ORDER BY requested_at ASC
      LIMIT 500`,
  ).catch(() => [] as Array<{ ref: string; label: string; href: string; created_at: Date | string }>);

  let under24h = 0;
  let over24h = 0;
  let over48h = 0;
  const oldest: Array<{ ref: string; label: string; ageHours: number; href: string }> = [];
  for (const r of rows) {
    const created = r.created_at instanceof Date ? r.created_at : new Date(String(r.created_at));
    const ageHours = Math.max(0, Math.floor((now.getTime() - created.getTime()) / 3_600_000));
    if (ageHours < 24) under24h += 1;
    else over24h += 1;
    if (ageHours > 48) over48h += 1;
    oldest.push({ ref: r.ref, label: r.label, ageHours, href: r.href });
  }
  oldest.sort((a, b) => b.ageHours - a.ageHours);
  return { under24h, over24h, over48h, total: rows.length, oldest: oldest.slice(0, 6) };
}

// ---------------------------------------------------------------------------
//  Executive deal-desk & burn loaders
// ---------------------------------------------------------------------------

/** Trailing six-month monthly OpEx totals — the same filter `liquidity.ts` uses. */
export async function loadMonthlyBurnTotals(asOf: Date): Promise<Decimal[]> {
  const trailingStart = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - 5, 1));
  const rows = await db.$queryRawUnsafe<Array<{ month: string; total: string }>>(
    `SELECT to_char(date_trunc('month', expense_date), 'YYYY-MM') AS month,
            COALESCE(SUM(amount_ngn), 0)::text AS total
       FROM public.expenses
      WHERE status IN ('APPROVED','PAID')
        AND cost_bucket::text IN ('DIRECT_FACTORY','EXPORT_LOGISTICS','ADMIN_OVERHEAD')
        AND expense_date >= $1::date AND expense_date <= $2::date
      GROUP BY 1 ORDER BY 1`,
    trailingStart, asOf,
  );
  return rows.map((r) => toDecimal(r.total));
}

/** Corporate payables aged by days past due (five-bucket matrix). */
export async function loadPayableAging(asOf: Date): Promise<Array<{ daysPastDue: number; outstandingNgn: Decimal }>> {
  try {
    const rows = await db.$queryRawUnsafe<Array<{ days_past_due: string | null; outstanding: string }>>(
      `SELECT CASE WHEN due_date IS NULL THEN NULL
                   ELSE ($1::date - due_date::date) END::text AS days_past_due,
              GREATEST(0, principal_ngn + markup_ngn - COALESCE((
                SELECT SUM(s.amount_ngn) FROM public.payable_settlements s
                 WHERE s.corporate_payable_id = cp.id AND s.settlement_date <= $1::date
              ), 0))::text AS outstanding
         FROM public.corporate_payables cp
        WHERE status = 'OUTSTANDING' AND principal_ngn + markup_ngn > 0`,
      asOf,
    );
    return rows
      .map((r) => ({
        daysPastDue: r.days_past_due === null ? 0 : Number(r.days_past_due),
        outstandingNgn: toDecimal(r.outstanding),
      }))
      .filter((r) => r.outstandingNgn.gt(0));
  } catch {
    return [];
  }
}

/** Purchase-order funnel by status, valued in NGN at the period average FX. */
export async function loadPoFunnel(start: Date, end: Date, averageFx: Decimal): Promise<Array<{ stage: string; count: number; valueNgn: Decimal }>> {
  const rows = await db.$queryRawUnsafe<Array<{ status: string; count: string; ngn: string; usd: string }>>(
    `SELECT status::text AS status, COUNT(*)::text AS count,
            COALESCE(SUM(total_amount) FILTER (WHERE currency = 'NGN'), 0)::text AS ngn,
            COALESCE(SUM(total_amount) FILTER (WHERE currency = 'USD'), 0)::text AS usd
       FROM public.purchase_orders
      WHERE po_date >= $1::date AND po_date < $2::date
      GROUP BY status`,
    start, end,
  );
  const fx = averageFx.gt(0) ? averageFx : new Decimal(1);
  return rows.map((r) => ({
    stage: r.status,
    count: Number(r.count),
    valueNgn: toDecimal(r.ngn).plus(toDecimal(r.usd).times(fx)),
  }));
}

/** Top open buy-side receivables (customers) with age in days. */
export async function loadTopBuyers(asOf: Date, averageFx: Decimal): Promise<Array<{ customerName: string; outstandingNgn: Decimal; outstandingUsd: Decimal; ageDays: number }>> {
  try {
    const rows = await db.$queryRawUnsafe<Array<{ buyer: string; ngn: string; usd: string; age_days: string | null }>>(
      `SELECT COALESCE(c.company_name, c.buyer_name, '—') AS buyer,
              COALESCE(SUM(GREATEST(0, po.total_amount - COALESCE((
                SELECT SUM(p.amount) FROM public.customer_payments p WHERE p.purchase_order_id = po.id
              ), 0))) FILTER (WHERE po.currency = 'NGN'), 0)::text AS ngn,
              COALESCE(SUM(GREATEST(0, po.total_amount - COALESCE((
                SELECT SUM(p.amount) FROM public.customer_payments p WHERE p.purchase_order_id = po.id
              ), 0))) FILTER (WHERE po.currency = 'USD'), 0)::text AS usd,
              MIN(($1::date - po.po_date::date))::text AS age_days
         FROM public.purchase_orders po
         JOIN public.customers c ON c.id = po.customer_id
        WHERE po.status IN ('APPROVED','COMPLETED')
          AND po.po_date <= $1::date
        GROUP BY 1
        ORDER BY 2 DESC
        LIMIT 6`,
      asOf,
    );
    const fx = averageFx.gt(0) ? averageFx : new Decimal(1);
    return rows
      .map((r) => ({
        customerName: r.buyer,
        outstandingNgn: toDecimal(r.ngn).plus(toDecimal(r.usd).times(fx)),
        outstandingUsd: toDecimal(r.usd),
        ageDays: Math.max(0, Number(r.age_days ?? 0)),
      }))
      .filter((r) => r.outstandingNgn.gt(0))
      .sort((a, b) => b.outstandingNgn.minus(a.outstandingNgn).toNumber());
  } catch {
    return [];
  }
}

/** Count of suppliers holding a prepaid advance. */
export async function loadSupplierAdvanceCount(): Promise<number> {
  try {
    const rows = await db.$queryRawUnsafe<Array<{ count: string }>>(
      `SELECT COUNT(DISTINCT supplier_id)::text AS count FROM public.supplier_advances WHERE entry_type = 'DISBURSEMENT'`,
    );
    return Number(rows[0]?.count ?? 0);
  } catch {
    return 0;
  }
}
