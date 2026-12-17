/**
 * ============================================================================
 *  POULTRY JOURNAL — double-entry posting for the poultry division
 *  ---------------------------------------------------------------------------
 *  Every farm posting writes a balanced `JournalEntry` (a `journal_entries`
 *  document with `journal_lines` on both sides). The kobo balance is enforced
 *  twice: `assertBalancedJournal` before the write, and the PostgreSQL deferred
 *  constraint trigger `trg_journal_lines_balanced` at COMMIT. An unbalanced
 *  entry cannot exist in this database.
 *
 *  The GL chart is seeded (see migrations 0016/0017). The codes used here are
 *  the ones the poultry engine constants name:
 *
 *    1440 Feed & grain store        1470 Egg room inventory
 *    1450 Vet pharmacy store        1550 Biological asset — growing
 *    1560 Biological asset — layer  1569 Accumulated amortization
 *    4130 Egg sales revenue         4140 Bird & manure revenue
 *    5130 Flock amortization / COGS 5140 Abnormal mortality loss
 *    6120 Farm-house overhead
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { db as rootDb } from '@/lib/db';
import { Decimal, money, toDecimal, toMoneyString, toRateString } from '@/lib/money';
import { assertBalancedJournal, GL, type GlCode, type JournalLeg } from '@/services/poultry-engine';

type Db = PrismaClient | Prisma.TransactionClient;

/** Turn a `YYYY-MM-DD` string / Date into a UTC-midnight Date for a DATE column. */
export function utcDay(v: Date | string): Date {
  if (v instanceof Date) return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  return new Date(`${String(v).slice(0, 10)}T00:00:00Z`);
}

export interface PostJournalInput {
  /** Posting date, `YYYY-MM-DD` or a Date. */
  entryDate: Date | string;
  /** Domain entity that produced the entry (FLOCK_BATCH, DAILY_EGG_COLLECTION, …). */
  sourceType: string;
  sourceId?: string | null;
  memo: string;
  legs: readonly JournalLeg[];
  postedById?: string | null;
}

export interface PostedJournal {
  id: string;
  entryRef: string;
  debitNgn: Decimal;
  creditNgn: Decimal;
}

/** `JE-YYYY-NNNNNN` — a running reference, safe to compute inside a txn. */
async function nextEntryRef(tx: Db): Promise<string> {
  const count = await tx.journalEntry.count();
  return `JE-${new Date().getUTCFullYear()}-${String(count + 1).padStart(6, '0')}`;
}

/**
 * Post one balanced journal entry. Runs inside the caller's transaction so the
 * entry commits or rolls back with the business document that produced it.
 *
 * Returns null (and writes nothing) when the journal is empty — a zero-amount
 * event (a normal-mortality day with no write-off, a fully amortized month)
 * is not a posting.
 */
export async function postJournal(
  tx: Db,
  input: PostJournalInput,
): Promise<PostedJournal | null> {
  const legs = input.legs.filter((l) => toDecimal(l.amountNgn).gt(0));
  if (legs.length === 0) return null;

  // Fail early with a readable message; the DB trigger is the final backstop.
  const balance = assertBalancedJournal(legs);

  // Resolve every GL code to its account row up front, so a missing seed is a
  // named error rather than a foreign-key violation deep in the transaction.
  const codes = [...new Set(legs.map((l) => l.glCode))];
  const accounts = await tx.glAccount.findMany({ where: { accountCode: { in: codes } } });
  const byCode = new Map(accounts.map((a) => [a.accountCode, a]));
  for (const code of codes) {
    if (!byCode.has(code)) {
      throw new Error(`[poultry-journal] GL account ${code} is not seeded. Apply migration 0016/0017.`);
    }
  }

  const entryRef = await nextEntryRef(tx);
  const entry = await tx.journalEntry.create({
    data: {
      entryRef,
      entryDate: utcDay(input.entryDate),
      division: 'POULTRY_FARM',
      sourceType: input.sourceType.slice(0, 60),
      sourceId: input.sourceId ? String(input.sourceId).slice(0, 80) : null,
      memo: input.memo.slice(0, 300),
      postedById: input.postedById ?? null,
    },
    select: { id: true, entryRef: true },
  });

  await tx.journalLine.createMany({
    data: legs.map((leg) => ({
      journalEntryId: entry.id,
      glAccountId: byCode.get(leg.glCode)!.id,
      debitNgn: leg.side === 'DEBIT' ? toMoneyString(leg.amountNgn) : '0.00',
      creditNgn: leg.side === 'CREDIT' ? toMoneyString(leg.amountNgn) : '0.00',
      memo: leg.memo ? leg.memo.slice(0, 300) : null,
    })),
  });

  return { id: entry.id, entryRef: entry.entryRef, debitNgn: balance.debitNgn, creditNgn: balance.creditNgn };
}

// ---------------------------------------------------------------------------
//  GL TRIAL BALANCE / BALANCES — used by the farm-house financial pack
// ---------------------------------------------------------------------------

export interface GlBalanceRow {
  accountCode: string;
  name: string;
  accountType: string;
  debitNgn: Decimal;
  creditNgn: Decimal;
  /** Signed balance for display: ASSET/EXPENSE debit-positive; REVENUE/LIABILITY credit-positive. */
  balanceNgn: Decimal;
}

const DEBIT_NATURE = new Set(['ASSET', 'EXPENSE', 'CONTRA_ASSET']);

/**
 * Aggregate every GL account's debit/credit within [start, end) for the
 * poultry division. An account with no movement still appears (zero) so the
 * trial balance lists the whole chart.
 */
export async function poultryTrialBalance(start: Date, end: Date, client: Db = rootDb): Promise<GlBalanceRow[]> {
  const accounts = await client.glAccount.findMany({
    where: { division: 'POULTRY_FARM' },
    orderBy: { accountCode: 'asc' },
    select: { id: true, accountCode: true, name: true, accountType: true },
  });
  const sums = await client.$queryRawUnsafe<Array<{ gl_account_id: string; debit: string; credit: string }>>(
    `SELECT jl.gl_account_id,
            COALESCE(SUM(jl.debit_ngn),0)::text AS debit,
            COALESCE(SUM(jl.credit_ngn),0)::text AS credit
       FROM public.journal_lines jl
       JOIN public.journal_entries je ON je.id = jl.journal_entry_id
      WHERE je.division = 'POULTRY_FARM'
        AND je.entry_date >= $1::date AND je.entry_date < $2::date
      GROUP BY jl.gl_account_id`,
    start, end,
  );
  const sumById = new Map(sums.map((s) => [s.gl_account_id, s]));

  return accounts.map((a) => {
    const s = sumById.get(a.id);
    const debit = money(s?.debit ?? '0');
    const credit = money(s?.credit ?? '0');
    const debitNature = DEBIT_NATURE.has(a.accountType);
    // ASSET/EXPENSE/CONTRA_ASSET are debit-nature; a contra-asset is displayed
    // as a negative asset so the balance sheet subtracts it without a
    // hard-coded sign. REVENUE/LIABILITY are credit-nature.
    const raw = debitNature ? debit.minus(credit) : credit.minus(debit);
    const balance = a.accountType === 'CONTRA_ASSET' ? raw.negated() : raw;
    return {
      accountCode: a.accountCode,
      name: a.name,
      accountType: a.accountType,
      debitNgn: debit,
      creditNgn: credit,
      balanceNgn: money(balance),
    };
  });
}

/** Sum posted debits across the poultry GL within [start, end). */
export async function poultryGlTotal(start: Date, end: Date, client: Db = rootDb): Promise<{ debitNgn: Decimal; creditNgn: Decimal }> {
  const rows = await client.$queryRawUnsafe<Array<{ debit: string; credit: string }>>(
    `SELECT COALESCE(SUM(jl.debit_ngn),0)::text AS debit, COALESCE(SUM(jl.credit_ngn),0)::text AS credit
       FROM public.journal_lines jl
       JOIN public.journal_entries je ON je.id = jl.journal_entry_id
      WHERE je.division = 'POULTRY_FARM'
        AND je.entry_date >= $1::date AND je.entry_date < $2::date`,
    start, end,
  );
  return {
    debitNgn: money(rows[0]?.debit ?? '0'),
    creditNgn: money(rows[0]?.credit ?? '0'),
  };
}

/** Move `amountNgn` from one GL account to another as a balanced journal. */
export function transferLegs(from: GlCode, to: GlCode, amountNgn: Decimal | string, memoFrom?: string, memoTo?: string): JournalLeg[] {
  const amt = toMoneyString(amountNgn);
  return [
    { glCode: to, side: 'DEBIT', amountNgn: amt, memo: memoTo },
    { glCode: from, side: 'CREDIT', amountNgn: amt, memo: memoFrom },
  ];
}

export { GL };
