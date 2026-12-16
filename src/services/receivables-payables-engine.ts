/**
 * ============================================================================
 *  RECEIVABLES / PAYABLES ENGINE
 *  ---------------------------------------------------------------------------
 *  Two ledgers that legacy bookkeeping blurred together:
 *
 *    CUSTOMER RECEIVABLES (A/R)
 *      Approved / completed purchase orders up to `endDate`, net of customer
 *      receipts. PENDING (draft) POs are NOT receivables — they are returned
 *      separately as `poPipeline`. Aging buckets are measured from PO date to
 *      the reporting date: Current / 1–30 / 31–60 / 61–90 / 90+.
 *
 *    CORPORATE / INVESTOR PAYABLES
 *      principal + markup − settlements up to `endDate`, split into current,
 *      overdue (past due date) and maturing within 30 days.
 *
 *  Everything is Decimal; no float touches money. The pure functions accept
 *  plain row arrays so every bucket boundary is unit-testable, and the
 *  DB loaders below issue bounded grouped queries (never per-PO loops).
 * ============================================================================
 */

import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import { receiptsInPoCurrency } from './commercial-controls';

export type AgingBucket = 'CURRENT' | 'DAYS_1_30' | 'DAYS_31_60' | 'DAYS_61_90' | 'DAYS_90_PLUS';

export const AGING_BUCKET_LABELS: Record<AgingBucket, string> = {
  CURRENT: 'Current',
  DAYS_1_30: '1–30 Days',
  DAYS_31_60: '31–60 Days',
  DAYS_61_90: '61–90 Days',
  DAYS_90_PLUS: '90+ Days',
};

export interface ReceivablePoRow {
  id: string;
  poNumber: string;
  poDate: Date;
  currency: 'NGN' | 'USD';
  totalAmount: string;
  status: 'PENDING' | 'APPROVED' | 'COMPLETED' | 'CANCELLED';
  payments: ReadonlyArray<{ amount: string; currency: 'NGN' | 'USD'; fxRateAtReceipt: string }>;
}

export interface ReceivablePoPosition {
  id: string;
  poNumber: string;
  poDate: Date;
  currency: 'NGN' | 'USD';
  totalAmount: Decimal;
  receivedInPoCurrency: Decimal;
  outstandingInPoCurrency: Decimal;
  outstandingNgn: Decimal;
  ageDays: number;
  bucket: AgingBucket;
  /** True when receipts exceed the contract value (overpayment control). */
  overpaid: boolean;
}

export interface PoPipelineItem {
  id: string;
  poNumber: string;
  poDate: Date;
  currency: 'NGN' | 'USD';
  totalAmount: Decimal;
  totalAmountNgn: Decimal;
}

export interface ReceivablesResult {
  asOf: Date;
  closingFxNgnPerUsd: Decimal;
  openReceivables: ReceivablePoPosition[];
  totalNgn: Decimal;
  totalByCurrency: { NGN: Decimal; USD: Decimal };
  aging: Array<{ bucket: AgingBucket; label: string; amountNgn: Decimal; count: number }>;
  poPipeline: PoPipelineItem[];
  pipelineTotalNgn: Decimal;
  exceptions: Array<{ code: 'OVER_PAYMENT'; message: string; entityId: string; amountNgn: string }>;
}

/**
 * Pure A/R computation.
 *
 * @param closingFx  closing USD/NGN rate used to translate USD balances.
 *                   MUST be a real rate — callers obtain it from the FX engine
 *                   which throws rather than falling back to 1.
 */
export function computeReceivables(
  rows: readonly ReceivablePoRow[],
  asOf: Date,
  closingFx: Decimal,
  opts: { onOrBefore?: Date } = {},
): ReceivablesResult {
  const cutoff = opts.onOrBefore ?? asOf;

  const openReceivables: ReceivablePoPosition[] = [];
  const poPipeline: PoPipelineItem[] = [];
  const exceptions: ReceivablesResult['exceptions'] = [];

  const agingMap = new Map<AgingBucket, { amountNgn: Decimal; count: number }>(
    (Object.keys(AGING_BUCKET_LABELS) as AgingBucket[]).map((b) => [b, { amountNgn: new Decimal(0), count: 0 }]),
  );

  let totalNgn = new Decimal(0);
  let totalNgnCcy = new Decimal(0);
  let totalUsdCcy = new Decimal(0);
  let pipelineTotalNgn = new Decimal(0);

  for (const po of rows) {
    if (po.status === 'CANCELLED') continue;
    if (po.poDate.getTime() > cutoff.getTime()) continue;

    const total = toDecimal(po.totalAmount);

    if (po.status === 'PENDING') {
      const ngn = po.currency === 'USD' ? usdToNgn(total, closingFx) : total;
      poPipeline.push({
        id: po.id,
        poNumber: po.poNumber,
        poDate: po.poDate,
        currency: po.currency,
        totalAmount: money(total),
        totalAmountNgn: money(ngn),
      });
      pipelineTotalNgn = pipelineTotalNgn.plus(ngn);
      continue;
    }

    // APPROVED / COMPLETED — receipts are normalised into the PO currency.
    // Use the same conversion and invalid-rate guard as payment posting and
    // the reconciliation diagnostic. Never invent an FX rate of one.
    const received = receiptsInPoCurrency(po.payments, po.currency);

    const outstanding = total.minus(received);
    if (outstanding.lte(0)) {
      if (outstanding.lt(0)) {
        exceptions.push({
          code: 'OVER_PAYMENT',
          message: `Purchase order ${po.poNumber} is overpaid by ${outstanding.abs().toFixed(2)} ${po.currency}.`,
          entityId: po.id,
          amountNgn: (po.currency === 'USD' ? usdToNgn(outstanding.abs(), closingFx) : outstanding.abs()).toFixed(2),
        });
      }
      continue;
    }

    const outstandingNgn = po.currency === 'USD' ? usdToNgn(outstanding, closingFx) : outstanding;
    const ageDays = Math.max(0, Math.floor((asOf.getTime() - po.poDate.getTime()) / 86_400_000));
    const bucket = ageBucketOf(ageDays);

    openReceivables.push({
      id: po.id,
      poNumber: po.poNumber,
      poDate: po.poDate,
      currency: po.currency,
      totalAmount: money(total),
      receivedInPoCurrency: money(received),
      outstandingInPoCurrency: money(outstanding),
      outstandingNgn: money(outstandingNgn),
      ageDays,
      bucket,
      overpaid: false,
    });

    totalNgn = totalNgn.plus(outstandingNgn);
    if (po.currency === 'USD') totalUsdCcy = totalUsdCcy.plus(outstanding);
    else totalNgnCcy = totalNgnCcy.plus(outstanding);

    const a = agingMap.get(bucket)!;
    a.amountNgn = a.amountNgn.plus(outstandingNgn);
    a.count += 1;
  }

  openReceivables.sort((a, b) => b.outstandingNgn.comparedTo(a.outstandingNgn));

  const aging = (Object.keys(AGING_BUCKET_LABELS) as AgingBucket[]).map((bucket) => {
    const a = agingMap.get(bucket)!;
    return { bucket, label: AGING_BUCKET_LABELS[bucket], amountNgn: money(a.amountNgn), count: a.count };
  });

  return {
    asOf,
    closingFxNgnPerUsd: closingFx,
    openReceivables,
    totalNgn: money(totalNgn),
    totalByCurrency: { NGN: money(totalNgnCcy), USD: money(totalUsdCcy) },
    aging,
    poPipeline,
    pipelineTotalNgn: money(pipelineTotalNgn),
    exceptions,
  };
}

export function ageBucketOf(ageDays: number): AgingBucket {
  if (ageDays <= 0) return 'CURRENT';
  if (ageDays <= 30) return 'DAYS_1_30';
  if (ageDays <= 60) return 'DAYS_31_60';
  if (ageDays <= 90) return 'DAYS_61_90';
  return 'DAYS_90_PLUS';
}

// ---------------------------------------------------------------------------
//  Corporate / investor payables
// ---------------------------------------------------------------------------

export interface CorporatePayableRow {
  id: string;
  payableRef: string;
  creditorName: string;
  principalNgn: string;
  markupNgn: string;
  dueDate: Date | null;
  status: 'OUTSTANDING' | 'PARTIALLY_SETTLED' | 'SETTLED' | 'WRITTEN_OFF' | 'CANCELLED';
  settlements: ReadonlyArray<{ amountNgn: string; settlementDate: Date }>;
}

export interface PayablePosition {
  id: string;
  payableRef: string;
  creditorName: string;
  principalNgn: Decimal;
  markupNgn: Decimal;
  totalObligationNgn: Decimal;
  settledNgn: Decimal;
  outstandingNgn: Decimal;
  dueDate: Date | null;
  daysPastDue: number;
  overdue: boolean;
  maturingWithin30: boolean;
}

export interface CorporatePayablesResult {
  asOf: Date;
  positions: PayablePosition[];
  currentPayablesNgn: Decimal;
  overduePayablesNgn: Decimal;
  maturing30DaysNgn: Decimal;
  totalOutstandingNgn: Decimal;
  exceptions: Array<{ code: 'PAYABLE_OVERPAYMENT'; message: string; entityId: string; amountNgn: string }>;
}

/**
 * Pure corporate-payables computation. Settlements dated after `asOf` are
 * excluded so the position is point-in-time.
 */
export function computeCorporatePayables(
  rows: readonly CorporatePayableRow[],
  asOf: Date,
): CorporatePayablesResult {
  const positions: PayablePosition[] = [];
  const exceptions: CorporatePayablesResult['exceptions'] = [];

  let current = new Decimal(0);
  let overdue = new Decimal(0);
  let maturing30 = new Decimal(0);
  let total = new Decimal(0);

  for (const p of rows) {
    if (p.status === 'CANCELLED' || p.status === 'WRITTEN_OFF') continue;

    const principal = toDecimal(p.principalNgn);
    const markup = toDecimal(p.markupNgn);
    const obligation = principal.plus(markup);

    let settled = new Decimal(0);
    for (const s of p.settlements) {
      if (s.settlementDate.getTime() <= asOf.getTime()) settled = settled.plus(toDecimal(s.amountNgn));
    }

    const outstanding = obligation.minus(settled);
    if (outstanding.lte(0)) {
      if (outstanding.lt(0)) {
        exceptions.push({
          code: 'PAYABLE_OVERPAYMENT',
          message: `Payable ${p.payableRef} (${p.creditorName}) is over-settled by ${outstanding.abs().toFixed(2)} NGN.`,
          entityId: p.id,
          amountNgn: outstanding.abs().toFixed(2),
        });
      }
      continue;
    }

    const daysPastDue = p.dueDate
      ? Math.floor((asOf.getTime() - p.dueDate.getTime()) / 86_400_000)
      : 0;
    const isOverdue = p.dueDate !== null && daysPastDue > 0;
    const isMaturing30 =
      p.dueDate !== null && daysPastDue <= 0 && daysPastDue >= -30;

    positions.push({
      id: p.id,
      payableRef: p.payableRef,
      creditorName: p.creditorName,
      principalNgn: money(principal),
      markupNgn: money(markup),
      totalObligationNgn: money(obligation),
      settledNgn: money(settled),
      outstandingNgn: money(outstanding),
      dueDate: p.dueDate,
      daysPastDue,
      overdue: isOverdue,
      maturingWithin30: isMaturing30,
    });

    total = total.plus(outstanding);
    if (isOverdue) overdue = overdue.plus(outstanding);
    else current = current.plus(outstanding);
    if (isMaturing30) maturing30 = maturing30.plus(outstanding);
  }

  positions.sort((a, b) => b.outstandingNgn.comparedTo(a.outstandingNgn));

  return {
    asOf,
    positions,
    currentPayablesNgn: money(current),
    overduePayablesNgn: money(overdue),
    maturing30DaysNgn: money(maturing30),
    totalOutstandingNgn: money(total),
    exceptions,
  };
}

/**
 * One register line with its obligation, settlements and balance.
 */
export interface PayableLedgerLine {
  id: string;
  payableRef: string;
  creditorName: string;
  status: CorporatePayableRow['status'];
  dueDate: Date | null;
  principalNgn: Decimal;
  markupNgn: Decimal;
  obligationNgn: Decimal;
  settledNgn: Decimal;
  /** Never negative: an over-settlement is reported as an exception, not a credit. */
  outstandingNgn: Decimal;
  /** Cancelled and written-off obligations are shown on the register but not owed. */
  live: boolean;
}

export interface PayableLedger {
  asOf: Date;
  lines: PayableLedgerLine[];
  /** Register lines that are neither cancelled nor written off. */
  liveCount: number;
  /** Live lines still carrying a balance — the open facilities. */
  openCount: number;
  principalNgn: Decimal;
  markupNgn: Decimal;
  obligationNgn: Decimal;
  settledNgn: Decimal;
  outstandingNgn: Decimal;
}

/**
 * The one definition of the payable register, for every reader of it.
 *
 *   obligation  = principal + contractual markup
 *   settled     = settlements dated on or before `asOf`
 *   outstanding = max(0, obligation − settled)
 *
 * Two traps this closes, both of which produced wrong figures on a real
 * document:
 *
 *   • The payable ledger used to total PRINCIPAL only while settlements clear
 *     principal + markup, so its "Outstanding" read NEGATIVE once settlements
 *     ran past principal.
 *   • Cancelled and written-off obligations are not owed. They stay on the
 *     register so the audit trail is visible, but never enter the totals.
 */
export function computePayableLedger(
  rows: readonly CorporatePayableRow[],
  asOf: Date,
): PayableLedger {
  const lines: PayableLedgerLine[] = [];
  let liveCount = 0;
  let openCount = 0;
  let principal = new Decimal(0);
  let markup = new Decimal(0);
  let settledTotal = new Decimal(0);
  let outstandingTotal = new Decimal(0);

  for (const p of rows) {
    const live = p.status !== 'CANCELLED' && p.status !== 'WRITTEN_OFF';
    const pPrincipal = toDecimal(p.principalNgn);
    const pMarkup = toDecimal(p.markupNgn);
    const obligation = pPrincipal.plus(pMarkup);

    let pSettled = new Decimal(0);
    for (const s of p.settlements) {
      if (s.settlementDate.getTime() <= asOf.getTime()) pSettled = pSettled.plus(toDecimal(s.amountNgn));
    }
    const outstanding = Decimal.max(new Decimal(0), obligation.minus(pSettled));

    lines.push({
      id: p.id,
      payableRef: p.payableRef,
      creditorName: p.creditorName,
      status: p.status,
      dueDate: p.dueDate,
      principalNgn: money(pPrincipal),
      markupNgn: money(pMarkup),
      obligationNgn: money(obligation),
      settledNgn: money(pSettled),
      outstandingNgn: money(outstanding),
      live,
    });

    if (!live) continue;
    liveCount += 1;
    if (outstanding.gt(0)) openCount += 1;
    principal = principal.plus(pPrincipal);
    markup = markup.plus(pMarkup);
    settledTotal = settledTotal.plus(pSettled);
    outstandingTotal = outstandingTotal.plus(outstanding);
  }

  return {
    asOf,
    lines,
    liveCount,
    openCount,
    principalNgn: money(principal),
    markupNgn: money(markup),
    obligationNgn: money(principal.plus(markup)),
    settledNgn: money(settledTotal),
    outstandingNgn: money(outstandingTotal),
  };
}

// ---------------------------------------------------------------------------
//  DB loaders — grouped, bounded queries
// ---------------------------------------------------------------------------

interface PoLoaderRow {
  id: string;
  po_number: string;
  po_date: Date | string;
  currency: 'NGN' | 'USD';
  total_amount: string;
  status: string;
}

interface PaymentLoaderRow {
  purchase_order_id: string;
  amount: string;
  currency: 'NGN' | 'USD';
  fx_rate_at_receipt: string;
}

interface PayableLoaderRow {
  id: string;
  payable_ref: string;
  creditor_name: string;
  principal_ngn: string;
  markup_ngn: string;
  due_date: Date | string | null;
  status: string;
}

interface SettlementLoaderRow {
  corporate_payable_id: string;
  amount_ngn: string;
  settlement_date: Date | string;
}

function toDay(v: Date | string): Date {
  if (v instanceof Date) return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  const [y, m, d] = v.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/** Every PO up to the date with its receipts — two grouped queries total. */
export async function getReceivables(
  asOf: Date,
  closingFx: Decimal,
  opts: { onOrBefore?: Date } = {},
): Promise<ReceivablesResult> {
  const { db } = await import('@/lib/db');
  const cutoff = opts.onOrBefore ?? asOf;
  const cutoffEnd = new Date(toDay(cutoff).getTime() + 86_400_000);

  const [poRows, paymentRows] = await Promise.all([
    db.$queryRawUnsafe<PoLoaderRow[]>(
      `SELECT id, po_number, po_date, currency::text AS currency, total_amount::text AS total_amount, status::text AS status
       FROM public.purchase_orders
       WHERE status IN ('PENDING','APPROVED','COMPLETED') AND po_date < $1::date`,
      cutoffEnd,
    ),
    db.$queryRawUnsafe<PaymentLoaderRow[]>(
      `SELECT purchase_order_id, amount::text AS amount, currency::text AS currency,
              fx_rate_at_receipt::text AS fx_rate_at_receipt
       FROM public.customer_payments
       WHERE receipt_date < $1::date`,
      cutoffEnd,
    ),
  ]);

  const paymentsBy = new Map<string, PaymentLoaderRow[]>();
  for (const p of paymentRows) {
    const list = paymentsBy.get(p.purchase_order_id) ?? [];
    list.push(p);
    paymentsBy.set(p.purchase_order_id, list);
  }

  const rows: ReceivablePoRow[] = poRows.map((po) => ({
    id: po.id,
    poNumber: po.po_number,
    poDate: toDay(po.po_date),
    currency: po.currency,
    totalAmount: po.total_amount,
    status: po.status as ReceivablePoRow['status'],
    payments: (paymentsBy.get(po.id) ?? []).map((p) => ({
      amount: p.amount,
      currency: p.currency,
      fxRateAtReceipt: p.fx_rate_at_receipt,
    })),
  }));

  return computeReceivables(rows, toDay(asOf), closingFx, { onOrBefore: toDay(cutoff) });
}

/** Corporate payables with settlements up to the date — two grouped queries. */
export async function getCorporatePayablesPosition(asOf: Date): Promise<CorporatePayablesResult> {
  const { db } = await import('@/lib/db');
  const end = new Date(toDay(asOf).getTime() + 86_400_000);

  const [payableRows, settlementRows] = await Promise.all([
    db.$queryRawUnsafe<PayableLoaderRow[]>(
      `SELECT id, payable_ref, creditor_name, principal_ngn::text AS principal_ngn,
              markup_ngn::text AS markup_ngn, due_date, status::text AS status
       FROM public.corporate_payables
       WHERE status NOT IN ('CANCELLED','WRITTEN_OFF')`,
    ),
    db.$queryRawUnsafe<SettlementLoaderRow[]>(
      `SELECT corporate_payable_id, amount_ngn::text AS amount_ngn, settlement_date
       FROM public.payable_settlements
       WHERE settlement_date < $1::date`,
      end,
    ),
  ]);

  const settlementsBy = new Map<string, SettlementLoaderRow[]>();
  for (const s of settlementRows) {
    const list = settlementsBy.get(s.corporate_payable_id) ?? [];
    list.push(s);
    settlementsBy.set(s.corporate_payable_id, list);
  }

  const rows: CorporatePayableRow[] = payableRows.map((p) => ({
    id: p.id,
    payableRef: p.payable_ref,
    creditorName: p.creditor_name,
    principalNgn: p.principal_ngn,
    markupNgn: p.markup_ngn,
    dueDate: p.due_date ? toDay(p.due_date) : null,
    status: p.status as CorporatePayableRow['status'],
    settlements: (settlementsBy.get(p.id) ?? []).map((s) => ({
      amountNgn: s.amount_ngn,
      settlementDate: toDay(s.settlement_date),
    })),
  }));

  return computeCorporatePayables(rows, toDay(asOf));
}
