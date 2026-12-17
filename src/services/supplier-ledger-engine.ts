/**
 * ============================================================================
 *  SUPPLIER LEDGER ENGINE
 *  ---------------------------------------------------------------------------
 *  A buying agent has TWO independent ledgers that must never be netted into
 *  a single number without explanation:
 *
 *    PREPAID ADVANCES (Current Asset)
 *      Cash paid out before goods are delivered. supplier_advances rows:
 *        DISBURSEMENT  (+)  increases the advance asset
 *        REFUND        (−)  agent returns cash (may be negative entry)
 *        ADJUSTMENT    (±)  correction
 *      Net advance asset = Σ signed amounts. Positive = we are owed goods or
 *      cash; a negative net means the agent has repaid more than advanced.
 *
 *    TRADE CREDITOR (Current Liability)
 *      Approved stock delivered but not yet paid for. stock_purchases rows:
 *        APPRAISED value = Σ total_ngn of APPROVED purchases
 *      Cash advanced is applied against delivered stock in FIFO delivery
 *      order; any excess delivery over advances becomes a payable to the
 *      supplier.
 *
 *  Pure functions over plain rows — no DB access here, so vitest can assert
 *  every scenario (advance > delivery, delivery > advance, refund, mixed).
 * ============================================================================
 */

import { Decimal, money, toDecimal } from '@/lib/money';

import { AccountingException } from './errors';

export interface AdvanceRow {
  id: string;
  transactionRef: string;
  entryType: 'DISBURSEMENT' | 'REFUND' | 'ADJUSTMENT';
  /** Signed NGN. DISBURSEMENT > 0; REFUND/ADJUSTMENT may be negative. */
  amountNgn: string;
  transactionDate: Date;
  description?: string | null;
}

export interface DeliveryRow {
  id: string;
  stockRef: string;
  purchaseDate: Date;
  /** NGN value of the approved delivery. */
  totalNgn: string;
  qtyKg: string;
  status: 'PENDING' | 'APPROVED' | 'CANCELLED';
}

export interface StatementEntry {
  date: Date;
  kind: 'ADVANCE' | 'DELIVERY';
  ref: string;
  description: string;
  /** Signed effect on the advance asset. */
  advanceDeltaNgn: Decimal;
  /** Effect on the trade creditor liability (delivery increases it). */
  creditorDeltaNgn: Decimal;
  advanceBalanceNgn: Decimal;
  creditorBalanceNgn: Decimal;
  qtyKg?: Decimal;
}

export interface SupplierLedgerResult {
  /** Current asset: cash sitting with the agent, net of refunds. */
  prepaidAdvanceNgn: Decimal;
  /** Current liability: approved deliveries not yet covered by advances. */
  tradeCreditorNgn: Decimal;
  /** Total delivered value (approved only). */
  totalDeliveredNgn: Decimal;
  /** Cash actually disbursed net of refunds/adjustments. */
  totalAdvancesNetNgn: Decimal;
  totalDeliveredKg: Decimal;
  /** Chronological running statement. */
  statement: StatementEntry[];
  exceptions: string[];
}

/**
 * Compute the supplier position.
 *
 * Algorithm:
 *  1. netAdvances = Σ signed advance amounts (DISBURSEMENT +, REFUND/ADJUST ±)
 *  2. deliveredValue = Σ total_ngn for APPROVED deliveries
 *  3. If netAdvances >= deliveredValue:
 *        prepaidAdvance = netAdvances − deliveredValue
 *        tradeCreditor  = 0
 *     else:
 *        prepaidAdvance = 0
 *        tradeCreditor  = deliveredValue − netAdvances
 *  4. Running statement interleaves both ledgers chronologically, tracking
 *     the advance balance and the creditor balance independently.
 */
export function computeSupplierLedger(
  advances: readonly AdvanceRow[],
  deliveries: readonly DeliveryRow[],
): SupplierLedgerResult {
  const exceptions: string[] = [];

  const approvedDeliveries = deliveries.filter((d) => d.status === 'APPROVED');

  let totalAdvancesNet = new Decimal(0);
  let totalDelivered = new Decimal(0);
  let totalDeliveredKg = new Decimal(0);

  // A REFUND is cash coming BACK from the buying agent, so it must reduce the
  // advance. The legacy ledger stores refunds as a POSITIVE amount and marks
  // the direction with `entry_type` (the importer re-signs negative legacy
  // cells into REFUND), so summing `amount_ngn` alone would ADD a clawback to
  // the advance instead of subtracting it.
  for (const a of advances) totalAdvancesNet = totalAdvancesNet.plus(signedAdvance(a));
  for (const d of approvedDeliveries) {
    totalDelivered = totalDelivered.plus(toDecimal(d.totalNgn));
    totalDeliveredKg = totalDeliveredKg.plus(toDecimal(d.qtyKg));
  }

  // Negative advances overall means the agent repaid more than was advanced.
  // That is unusual but not impossible; flag it for the CFO rather than
  // silently converting it into a creditor.
  if (totalAdvancesNet.lt(0)) {
    exceptions.push(
      `Net advances are negative (${totalAdvancesNet.toFixed(2)} NGN) — agent has refunded more than was disbursed. Review refund entries.`,
    );
  }

  let prepaidAdvance: Decimal;
  let tradeCreditor: Decimal;
  if (totalAdvancesNet.gte(totalDelivered)) {
    prepaidAdvance = money(totalAdvancesNet.minus(totalDelivered));
    tradeCreditor = new Decimal(0);
  } else {
    prepaidAdvance = new Decimal(0);
    tradeCreditor = money(totalDelivered.minus(totalAdvancesNet));
  }

  // Interleave chronologically.
  type Event =
    | { date: Date; kind: 'ADVANCE'; row: AdvanceRow }
    | { date: Date; kind: 'DELIVERY'; row: DeliveryRow };

  const events: Event[] = [
    ...advances.map((row): Event => ({ date: row.transactionDate, kind: 'ADVANCE', row })),
    ...approvedDeliveries.map((row): Event => ({ date: row.purchaseDate, kind: 'DELIVERY', row })),
  ].sort((a, b) => a.date.getTime() - b.date.getTime());

  let runningAdvance = new Decimal(0);
  let runningCreditor = new Decimal(0);
  const statement: StatementEntry[] = [];

  for (const ev of events) {
    if (ev.kind === 'ADVANCE') {
      const delta = signedAdvance(ev.row);
      runningAdvance = runningAdvance.plus(delta);
      // A refund larger than the outstanding advance does not create a negative
      // "advance" — it means the agent is owed, so the excess becomes a creditor.
      // Without this the statement's running balance disagreed with the position
      // totals (advance −10M vs creditor +10M for the same ledger).
      if (runningAdvance.lt(0)) {
        runningCreditor = runningCreditor.minus(runningAdvance);
        runningAdvance = new Decimal(0);
      }
      statement.push({
        date: ev.date,
        kind: 'ADVANCE',
        ref: ev.row.transactionRef,
        description: `${ev.row.entryType}${ev.row.description ? ` — ${ev.row.description}` : ''}`,
        advanceDeltaNgn: delta,
        creditorDeltaNgn: new Decimal(0),
        advanceBalanceNgn: runningAdvance,
        creditorBalanceNgn: runningCreditor,
      });
    } else {
      const delta = toDecimal(ev.row.totalNgn);
      runningCreditor = runningCreditor.plus(delta);
      // Apply available advance against this delivery.
      if (runningAdvance.gt(0)) {
        const applied = Decimal.min(runningAdvance, runningCreditor);
        runningAdvance = runningAdvance.minus(applied);
        runningCreditor = runningCreditor.minus(applied);
      }
      statement.push({
        date: ev.date,
        kind: 'DELIVERY',
        ref: ev.row.stockRef,
        description: `Approved stock delivery (${toDecimal(ev.row.qtyKg).toFixed(3)} kg)`,
        advanceDeltaNgn: new Decimal(0),
        creditorDeltaNgn: delta,
        advanceBalanceNgn: runningAdvance,
        creditorBalanceNgn: runningCreditor,
        qtyKg: toDecimal(ev.row.qtyKg),
      });
    }
  }

  return {
    prepaidAdvanceNgn: prepaidAdvance,
    tradeCreditorNgn: tradeCreditor,
    totalDeliveredNgn: money(totalDelivered),
    totalAdvancesNetNgn: money(totalAdvancesNet),
    totalDeliveredKg,
    statement,
    exceptions,
  };
}

// ============================================================================
//  DB-BACKED SUPPLIER RECONCILIATION — grouped SQL, zero per-supplier loops
//  ---------------------------------------------------------------------------
//  `computeSupplierLedger` above is the pure position calculator. The loader
//  below fetches every supplier's advances and approved deliveries in TWO
//  grouped queries (one for the advance ledger, one for deliveries) and folds
//  them into per-supplier positions in memory — never a query per supplier.
// ============================================================================

/**
 * Signed contribution of one advance-ledger row.
 *
 * DISBURSEMENT / ADJUSTMENT move cash TO the agent (positive). REFUND moves it
 * back (negative). The magnitude is taken from the row so the sign is decided
 * by `entry_type` alone, whether the source stored the amount as positive
 * (the modern convention) or negative (some legacy cells).
 */
export function signedAdvance(row: Pick<AdvanceRow, 'entryType' | 'amountNgn'>): Decimal {
  const amount = toDecimal(row.amountNgn);
  return row.entryType === 'REFUND' ? amount.abs().negated() : amount;
}

export interface SupplierPositionSummary {
  supplierId: string;
  legacyCode: string | null;
  name: string;
  /** Current-asset prepaid advance: funded cash − refunds − approved stock. */
  prepaidAdvanceNgn: Decimal;
  /** Current liability: approved stock delivered beyond funding. */
  tradeCreditorNgn: Decimal;
  totalDeliveredNgn: Decimal;
  totalDeliveredKg: Decimal;
  totalAdvancesNetNgn: Decimal;
  exceptions: string[];
}

export interface SupplierLedgerOverview {
  suppliers: SupplierPositionSummary[];
  totals: {
    prepaidAdvanceNgn: Decimal;
    tradeCreditorNgn: Decimal;
    totalDeliveredNgn: Decimal;
    totalAdvancesNetNgn: Decimal;
  };
}

interface SupplierAdvanceJoinRow {
  supplier_id: string;
  id: string;
  transaction_ref: string;
  entry_type: 'DISBURSEMENT' | 'REFUND' | 'ADJUSTMENT';
  amount_ngn: string;
  transaction_date: Date | string;
  description: string | null;
}

interface SupplierDeliveryJoinRow {
  supplier_id: string;
  id: string;
  stock_ref: string;
  purchase_date: Date | string;
  total_ngn: string;
  qty_kg: string;
  status: 'PENDING' | 'APPROVED' | 'CANCELLED';
}

function toDay(v: Date | string): Date {
  if (v instanceof Date) return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  const [y, m, d] = v.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/**
 * Every supplier's advances-vs-deliveries position up to `endDate` (inclusive).
 * Two grouped queries total, regardless of supplier count.
 */
export async function getSupplierPositions(endDate?: Date): Promise<SupplierLedgerOverview> {
  const { db } = await import('@/lib/db');
  const cutoff = endDate ? toDay(endDate) : null;
  const cutoffExclusive = cutoff ? new Date(cutoff.getTime() + 86_400_000) : null;

  const [supplierRows, advanceRows, deliveryRows] = await Promise.all([
    // Only suppliers that exist on the supplier register (`supplier_sheet` in
    // the legacy archive) hold a position in these statements. The masters
    // table carries 61 rows — a tail of placeholder, twin and one-off names
    // that were never on the register — and listing them all put names on the
    // schedule that the sheet does not recognise. The register is the source
    // of truth for "who is a supplier".
    db.$queryRawUnsafe<Array<{ id: string; legacy_supplier_code: string | null; name: string }>>(
      `SELECT s.id, s.legacy_supplier_code, s.name
         FROM public.suppliers s
        WHERE EXISTS (
          SELECT 1
            FROM legacy_mysql_archive.supplier_sheet sh
           WHERE sh.supplier_id = s.legacy_supplier_code
        )
        ORDER BY s.name`,
    ),
    cutoff
      ? db.$queryRawUnsafe<SupplierAdvanceJoinRow[]>(
          `SELECT supplier_id, id, transaction_ref, entry_type::text AS entry_type,
                  amount_ngn::text AS amount_ngn, transaction_date, description
           FROM public.supplier_advances
           WHERE transaction_date < $1::date
           ORDER BY transaction_date, transaction_ref`,
          cutoffExclusive,
        )
      : db.$queryRawUnsafe<SupplierAdvanceJoinRow[]>(
          `SELECT supplier_id, id, transaction_ref, entry_type::text AS entry_type,
                  amount_ngn::text AS amount_ngn, transaction_date, description
           FROM public.supplier_advances
           ORDER BY transaction_date, transaction_ref`,
        ),
    cutoff
      ? db.$queryRawUnsafe<SupplierDeliveryJoinRow[]>(
          `SELECT supplier_id, id, stock_ref, purchase_date, total_ngn::text AS total_ngn,
                  qty_kg::text AS qty_kg, status::text AS status
           FROM public.stock_purchases
           WHERE supplier_id IS NOT NULL AND status = 'APPROVED' AND purchase_date < $1::date
           ORDER BY purchase_date, stock_ref`,
          cutoffExclusive,
        )
      : db.$queryRawUnsafe<SupplierDeliveryJoinRow[]>(
          `SELECT supplier_id, id, stock_ref, purchase_date, total_ngn::text AS total_ngn,
                  qty_kg::text AS qty_kg, status::text AS status
           FROM public.stock_purchases
           WHERE supplier_id IS NOT NULL AND status = 'APPROVED'
           ORDER BY purchase_date, stock_ref`,
        ),
  ]);

  const advancesBy = new Map<string, AdvanceRow[]>();
  for (const r of advanceRows) {
    const list = advancesBy.get(r.supplier_id) ?? [];
    list.push({
      id: r.id,
      transactionRef: r.transaction_ref,
      entryType: r.entry_type,
      amountNgn: r.amount_ngn,
      transactionDate: toDay(r.transaction_date),
      description: r.description,
    });
    advancesBy.set(r.supplier_id, list);
  }

  const deliveriesBy = new Map<string, DeliveryRow[]>();
  for (const r of deliveryRows) {
    const list = deliveriesBy.get(r.supplier_id) ?? [];
    list.push({
      id: r.id,
      stockRef: r.stock_ref,
      purchaseDate: toDay(r.purchase_date),
      totalNgn: r.total_ngn,
      qtyKg: r.qty_kg,
      status: r.status,
    });
    deliveriesBy.set(r.supplier_id, list);
  }

  const suppliers: SupplierPositionSummary[] = supplierRows.map((s) => {
    const ledger = computeSupplierLedger(advancesBy.get(s.id) ?? [], deliveriesBy.get(s.id) ?? []);
    return {
      supplierId: s.id,
      legacyCode: s.legacy_supplier_code,
      name: s.name,
      prepaidAdvanceNgn: ledger.prepaidAdvanceNgn,
      tradeCreditorNgn: ledger.tradeCreditorNgn,
      totalDeliveredNgn: ledger.totalDeliveredNgn,
      totalDeliveredKg: ledger.totalDeliveredKg,
      totalAdvancesNetNgn: ledger.totalAdvancesNetNgn,
      exceptions: ledger.exceptions,
    };
  });

  const totals = suppliers.reduce(
    (acc, s) => ({
      prepaidAdvanceNgn: acc.prepaidAdvanceNgn.plus(s.prepaidAdvanceNgn),
      tradeCreditorNgn: acc.tradeCreditorNgn.plus(s.tradeCreditorNgn),
      totalDeliveredNgn: acc.totalDeliveredNgn.plus(s.totalDeliveredNgn),
      totalAdvancesNetNgn: acc.totalAdvancesNetNgn.plus(s.totalAdvancesNetNgn),
    }),
    {
      prepaidAdvanceNgn: new Decimal(0),
      tradeCreditorNgn: new Decimal(0),
      totalDeliveredNgn: new Decimal(0),
      totalAdvancesNetNgn: new Decimal(0),
    },
  );

  return { suppliers, totals };
}

export interface SupplierStatement {
  supplierId: string;
  legacyCode: string | null;
  name: string;
  periodStart: Date;
  periodEnd: Date;
  openingAdvanceNgn: Decimal;
  openingCreditorNgn: Decimal;
  closingAdvanceNgn: Decimal;
  closingCreditorNgn: Decimal;
  lines: StatementEntry[];
}

/**
 * Running supplier statement for the period [startDate, endDate). Opening
 * balances are every advance/delivery before the period start; period lines
 * are those dated inside the window, each carrying the running advance and
 * creditor balances.
 */
export async function getSupplierStatement(
  supplierId: string,
  startDate: Date,
  endDate: Date,
): Promise<SupplierStatement> {
  const { db } = await import('@/lib/db');
  const start = toDay(startDate);
  const end = toDay(endDate);

  const [supplier, advanceRows, deliveryRows] = await Promise.all([
    db.$queryRawUnsafe<Array<{ id: string; legacy_supplier_code: string | null; name: string }>>(
      `SELECT id, legacy_supplier_code, name FROM public.suppliers WHERE id = $1::uuid`,
      supplierId,
    ),
    db.$queryRawUnsafe<SupplierAdvanceJoinRow[]>(
      `SELECT supplier_id, id, transaction_ref, entry_type::text AS entry_type,
              amount_ngn::text AS amount_ngn, transaction_date, description
       FROM public.supplier_advances
       WHERE supplier_id = $1::uuid AND transaction_date < $2::date
       ORDER BY transaction_date, transaction_ref`,
      supplierId,
      end,
    ),
    db.$queryRawUnsafe<SupplierDeliveryJoinRow[]>(
      `SELECT supplier_id, id, stock_ref, purchase_date, total_ngn::text AS total_ngn,
              qty_kg::text AS qty_kg, status::text AS status
       FROM public.stock_purchases
       WHERE supplier_id = $1::uuid AND status = 'APPROVED' AND purchase_date < $2::date
       ORDER BY purchase_date, stock_ref`,
      supplierId,
      end,
    ),
  ]);

  const s = supplier[0];
  if (!s) throw new Error(`Supplier ${supplierId} not found`);

  const advancesAll: AdvanceRow[] = advanceRows.map((r) => ({
    id: r.id,
    transactionRef: r.transaction_ref,
    entryType: r.entry_type,
    amountNgn: r.amount_ngn,
    transactionDate: toDay(r.transaction_date),
    description: r.description,
  }));
  const deliveriesAll: DeliveryRow[] = deliveryRows.map((r) => ({
    id: r.id,
    stockRef: r.stock_ref,
    purchaseDate: toDay(r.purchase_date),
    totalNgn: r.total_ngn,
    qtyKg: r.qty_kg,
    status: r.status,
  }));

  const before = computeSupplierLedger(
    advancesAll.filter((a) => a.transactionDate.getTime() < start.getTime()),
    deliveriesAll.filter((d) => d.purchaseDate.getTime() < start.getTime()),
  );

  const full = computeSupplierLedger(advancesAll, deliveriesAll);
  const lines = full.statement.filter((l) => l.date.getTime() >= start.getTime() && l.date.getTime() < end.getTime());

  return {
    supplierId: s.id,
    legacyCode: s.legacy_supplier_code,
    name: s.name,
    periodStart: start,
    periodEnd: end,
    openingAdvanceNgn: before.prepaidAdvanceNgn,
    openingCreditorNgn: before.tradeCreditorNgn,
    closingAdvanceNgn: full.prepaidAdvanceNgn,
    closingCreditorNgn: full.tradeCreditorNgn,
    lines,
  };
}
