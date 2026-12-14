import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PrintToolbar from '@/components/ui/PrintToolbar';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { computeSupplierLedger } from '@/services/supplier-ledger-engine';
import { kgFormat, moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Supplier Statement (Print)' };

export default async function SupplierStatementPrintPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePermissionOrRedirect('stock.read');
  const { id } = await params;

  const res = await runQuery(async () => {
    const s = await db.supplier.findUnique({
      where: { id },
      select: {
        name: true, legacySupplierCode: true, city: true, state: true, phone: true,
        supplierAdvances: { orderBy: { transactionDate: 'asc' }, select: { id: true, transactionRef: true, entryType: true, amountNgn: true, transactionDate: true, description: true, product: { select: { name: true } } } },
        stockPurchases: { orderBy: { purchaseDate: 'asc' }, select: { id: true, stockRef: true, purchaseDate: true, totalNgn: true, qtyKg: true, status: true, product: { select: { name: true } } } },
      },
    });
    if (!s) return null;
    const ledger = computeSupplierLedger(
      s.supplierAdvances.map((a) => ({ id: a.id, transactionRef: a.transactionRef, entryType: a.entryType, amountNgn: a.amountNgn.toString(), transactionDate: a.transactionDate, description: a.description })),
      s.stockPurchases.map((p) => ({ id: p.id, stockRef: p.stockRef, purchaseDate: p.purchaseDate, totalNgn: p.totalNgn.toString(), qtyKg: p.qtyKg.toString(), status: p.status })),
    );
    const ref = new Map<string, { product: string | null; qty?: string }>();
    for (const a of s.supplierAdvances) ref.set(a.transactionRef, { product: a.product?.name ?? null });
    for (const p of s.stockPurchases) ref.set(p.stockRef, { product: p.product.name, qty: kgFormat(p.qtyKg) });
    return { s, ledger, ref };
  }, 'SupplierStatementPrint');

  if (!res.ok) return <DataUnavailable message="Supplier statement could not be loaded." detail={res.error} />;
  if (!res.data) notFound();
  const { s, ledger, ref } = res.data;

  return (
    <>
      <PrintToolbar backHref={`/suppliers/${id}`} backLabel="Supplier" title={`Statement — ${s.name}`} />
      <article className="cfo-card bg-white p-8 print:border-0 print:p-0 print:shadow-none">
        <header className="flex items-start justify-between border-b-2 border-cfo-navy pb-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-cfo-muted">Pluck Agro Allied Limited</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-cfo-navy">SUPPLIER STATEMENT OF ACCOUNT</h1>
            <p className="mt-0.5 text-[12px] text-cfo-muted">Advances (asset) and approved deliveries (trade creditor)</p>
          </div>
          <div className="text-right text-[12px]">
            <p className="text-[15px] font-bold text-cfo-navy">{s.name}</p>
            {s.legacySupplierCode && <p className="text-cfo-muted">Legacy: <span className="font-mono">{s.legacySupplierCode}</span></p>}
            <p className="text-cfo-muted">As at: <b className="text-cfo-ink">{new Date().toLocaleDateString('en-GB')}</b></p>
          </div>
        </header>

        <section className="mt-5 grid grid-cols-4 gap-4 text-center">
          {[
            { label: 'Prepaid Advance (Asset)', value: moneyNGN(ledger.prepaidAdvanceNgn), cls: 'text-cfo-green' },
            { label: 'Trade Creditor (Liability)', value: moneyNGN(ledger.tradeCreditorNgn), cls: 'text-cfo-orange' },
            { label: 'Net Advances Disbursed', value: moneyNGN(ledger.totalAdvancesNetNgn), cls: 'text-cfo-ink' },
            { label: 'Delivered (approved)', value: moneyNGN(ledger.totalDeliveredNgn), cls: 'text-cfo-ink' },
          ].map((b) => (
            <div key={b.label} className="rounded-lg border border-cfo-line p-3">
              <p className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{b.label}</p>
              <p className={`mt-1 text-[13px] font-bold tabular ${b.cls}`}>{b.value}</p>
            </div>
          ))}
        </section>

        <table className="cfo-table mt-6">
          <thead>
            <tr><th>Date</th><th>Reference</th><th>Kind</th><th>Detail</th><th className="text-right">Advance</th><th className="text-right">Delivered</th><th className="text-right">Adv. balance</th><th className="text-right">Creditor</th></tr>
          </thead>
          <tbody>
            {ledger.statement.map((e, i) => {
              const meta = ref.get(e.ref);
              return (
                <tr key={`${e.ref}-${i}`}>
                  <td>{e.date.toLocaleDateString('en-GB')}</td>
                  <td className="font-mono text-[10.5px]">{e.ref}</td>
                  <td>{e.kind}</td>
                  <td className="text-[10.5px] text-cfo-muted">{meta?.product ?? ''}{meta?.qty ? ` · ${meta.qty}` : ''}</td>
                  <td className="cfo-num">{e.advanceDeltaNgn.isZero() ? '—' : moneyNGN(e.advanceDeltaNgn, { code: false })}</td>
                  <td className="cfo-num">{e.creditorDeltaNgn.isZero() ? '—' : moneyNGN(e.creditorDeltaNgn, { code: false })}</td>
                  <td className="cfo-num">{moneyNGN(e.advanceBalanceNgn, { code: false })}</td>
                  <td className="cfo-num">{moneyNGN(e.creditorBalanceNgn, { code: false })}</td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <section className="mt-12 grid grid-cols-2 gap-10 text-[11px]">
          {['Prepared by (Accounts)', 'Acknowledged by Supplier'].map((label) => (
            <div key={label}>
              <div className="h-12 border-b border-cfo-ink" />
              <p className="mt-1 font-semibold text-cfo-ink">{label}</p>
              <p className="text-cfo-muted">Name, signature &amp; date</p>
            </div>
          ))}
        </section>

        <footer className="mt-8 border-t border-cfo-line pt-3 text-[10px] text-cfo-muted">
          Generated {new Date().toLocaleString('en-GB')} · Pluck Agro Allied Limited ERP · Statement is computed from approved ledger rows only.
        </footer>
      </article>
    </>
  );
}
