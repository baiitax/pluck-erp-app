/**
 * Read-only reconciliation diagnostics. This does not authorize go-live.
 * Usage: npx tsx scripts/verify-financial-reconciliation.ts [YYYY-MM-DD]
 *
 * The inventory identities verify consistency of the engine's derived
 * balances, not an independent warehouse or bank confirmation. A non-zero
 * exit code means at least one check failed or could not be executed.
 */
import 'dotenv/config';
import { db } from '@/lib/db';
import { Decimal } from '@/lib/money';
import { getInventoryPosition } from '@/services/inventory-engine';
import { getValuationPayload } from '@/services/valuation-engine';
import { contractTotal, payableState, paymentState, receiptsInPoCurrency } from '@/services/commercial-controls';
import { hasLegacyAnomaly, readLegacyAnomalyRegister } from '@/lib/legacy-anomaly';

type Result = { check: string; state: 'PASS' | 'FAIL' | 'ERROR'; detail: string };
const results: Result[] = [];
const record = (check: string, state: Result['state'], detail: string) => results.push({ check, state, detail });

async function main(): Promise<void> {
  const text = process.argv[2] ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error('Expected a reporting date YYYY-MM-DD.');
  const asOf = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(asOf.getTime()) || asOf.toISOString().slice(0, 10) !== text) throw new Error('Invalid reporting date.');
  const start = new Date(Date.UTC(asOf.getUTCFullYear(), 0, 1));
  const end = new Date(asOf.getTime() + 86_400_000);
  console.log(`Read-only reconciliation diagnostic · ${text} · period ${start.toISOString().slice(0, 10)} through ${text}`);
  try {
    const position = await getInventoryPosition(start, end);
    let failures = 0;
    for (const p of position.products) {
      const raw = p.rawOpeningKg.plus(p.rawPurchasedKg).minus(p.rawUsedKg).plus(p.rawAdjustmentKg).minus(p.rawClosingKg);
      const clean = p.cleanOpeningKg.plus(p.cleanGeneratedKg).plus(p.cleanTransferNetKg).minus(p.cleanDispatchedKg).plus(p.cleanAdjustmentKg).minus(p.cleanClosingKg);
      const waste = p.wasteOpeningKg.plus(p.wasteGeneratedKg).minus(p.wasteSoldKg).plus(p.wasteAdjustmentKg).minus(p.wasteClosingKg);
      for (const [stage, variance] of [['RAW', raw], ['CLEAN', clean], ['WASTE', waste]] as const) {
        if (!variance.isZero()) { failures++; console.error(`  ${p.legacyCode} ${stage} residual ${variance.toFixed(3)} KG`); }
      }
    }
    record('Inventory roll-forward identities', failures ? 'FAIL' : 'PASS', `${position.products.length} products × 3 stages; ${failures} discrepancies (engine consistency only)`);
    const critical = position.exceptions.filter(e => e.code === 'NEGATIVE_STOCK');
    record('Negative stock exceptions', critical.length ? 'FAIL' : 'PASS', `${critical.length} exceptions`);
    for (const e of critical) console.error(`  ${e.code}: ${e.message}`);
  } catch (e) { record('Inventory roll-forward identities', 'ERROR', String(e)); }

  try {
    const valuation = await getValuationPayload(start, end, asOf);
    const residual = valuation.balanceSheet.totalAssetsNgn.minus(valuation.balanceSheet.totalPayablesNgn).minus(valuation.valuation.enterpriseValueNgn);
    record('Assets − payables − EV', residual.isZero() ? 'PASS' : 'FAIL', `NGN ${residual.toFixed(2)} residual`);
  } catch (e) { record('Assets − payables − EV', 'ERROR', String(e)); }

  try {
    const orders = await db.purchaseOrder.findMany({ select: { poNumber: true, status: true, currency: true, qtyKg: true, unitPrice: true, freightAmount: true, totalAmount: true, paymentStatus: true, customerPayments: { select: { amount: true, currency: true, fxRateAtReceipt: true } } } });
    // A contract-total mismatch is only excused when a DIRECTOR classified that
    // exact record and that exact figure pair in the append-only audit register
    // (see lib/legacy-anomaly.ts). Any other mismatch still fails.
    const anomalies = await readLegacyAnomalyRegister(db);
    let errors = 0; let arithmeticErrors = 0; let classified = 0;
    for (const po of orders) {
      const calculated = contractTotal(po.qtyKg.toString(), po.unitPrice.toString(), po.freightAmount.toString());
      const stored = new Decimal(po.totalAmount.toString());
      if (!calculated.eq(stored)) {
        if (hasLegacyAnomaly(anomalies, 'PURCHASE_ORDER', po.poNumber, stored.toFixed(2), calculated.toFixed(2))) {
          classified++;
          console.error(`  PO ${po.poNumber}: classified legacy anomaly — invoiced total=${stored.toFixed(2)} vs contractTotal()=${calculated.toFixed(2)} ${po.currency}`);
        } else {
          arithmeticErrors++;
          console.error(`  PO ${po.poNumber}: contract total=${po.totalAmount.toString()} vs calculated=${calculated.toFixed(2)} ${po.currency}`);
        }
      }
      const paid = receiptsInPoCurrency(po.customerPayments.map(p => ({ amount: p.amount.toString(), currency: p.currency, fxRateAtReceipt: p.fxRateAtReceipt.toString() })), po.currency);
      const total = new Decimal(po.totalAmount.toString());
      const expected = paymentState(paid, total);
      if (!paid.isZero() && (po.status === 'PENDING' || po.status === 'CANCELLED') || expected !== po.paymentStatus || paid.gt(total)) {
        errors++; console.error(`  PO ${po.poNumber}: status=${po.status}, payment=${po.paymentStatus}, expected=${expected}, paid=${paid.toFixed(2)}, total=${total.toFixed(2)} ${po.currency}`);
      }
    }
    record('PO contract arithmetic', arithmeticErrors ? 'FAIL' : 'PASS', `${orders.length} orders checked; ${arithmeticErrors} unexplained mismatches, ${classified} classified legacy anomalies`);
    record('PO payment states', errors ? 'FAIL' : 'PASS', `${orders.length} orders checked; ${errors} mismatches or overpayments`);
  } catch (e) { record('PO payment states', 'ERROR', String(e)); }

  try {
    const payables = await db.corporatePayable.findMany({ select: { payableRef: true, status: true, dueDate: true, principalNgn: true, markupNgn: true, settlements: { select: { amountNgn: true } } } });
    let errors = 0; let excluded = 0; let overdue = 0;
    for (const p of payables) {
      if (p.status === 'CANCELLED' || p.status === 'WRITTEN_OFF') { excluded++; continue; }
      const total = new Decimal(p.principalNgn.toString()).plus(p.markupNgn.toString());
      const settled = p.settlements.reduce((sum, item) => sum.plus(item.amountNgn.toString()), new Decimal(0));
      const expected = payableState(settled, total);
      if (p.dueDate && p.dueDate < asOf && settled.lt(total)) overdue++;
      if (expected !== p.status || settled.gt(total)) {
        errors++; console.error(`  Payable ${p.payableRef}: status=${p.status}, expected=${expected}, settled=${settled.toFixed(2)}, due=${total.toFixed(2)} NGN`);
      }
    }
    record('Corporate payable states', errors ? 'FAIL' : 'PASS', `${payables.length} facilities; ${errors} mismatches, ${overdue} overdue (derived), ${excluded} cancelled/written-off excluded`);
  } catch (e) { record('Corporate payable states', 'ERROR', String(e)); }

  console.table(results);
  console.log('GO-LIVE SIGN-OFF: NOT GRANTED. Diagnostics do not replace independent reconciliation, security review, or completion of Phases 4–6.');
  if (results.some(r => r.state !== 'PASS')) process.exitCode = 1;
}

main().catch(error => { console.error('Verification failed:', error); process.exitCode = 1; }).finally(async () => { await db.$disconnect(); });
