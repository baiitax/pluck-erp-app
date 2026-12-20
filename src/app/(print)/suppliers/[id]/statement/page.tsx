import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PluckLetterheadWebSheet from '@/components/documents/PluckLetterheadWebSheet';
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
      <PluckLetterheadWebSheet
        docType="Supplier Statement of Account"
        reference={s.legacySupplierCode ?? s.name}
        date={new Date().toLocaleDateString('en-GB')}
        footerNote="Statement is computed from approved ledger rows only."
      >
        <section className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line pb-3">
          <p className="text-[13px] font-bold text-cfo-navy">{s.name}</p>
          <p className="text-[10px] text-cfo-muted">Advances (asset) and approved deliveries (trade creditor) · As at {new Date().toLocaleDateString('en-GB')}</p>
        </section>

        <section className="mt-4 grid grid-cols-4 gap-3 text-center">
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

        <table className="cfo-table mt-5">
          <thead>
            <tr><th>Date</th><th>Reference</th><th>Kind</th><th>Detail</th><th className="text-right">Advance</th><th className="text-right">Delivered</th><th className="text-right">Adv. balance</th><th className="text-right">Creditor</th></tr>
          </thead>
          <tbody>
            {ledger.statement.map((e, i) => {
              const meta = ref.get(e.ref);
              return (
                <tr key={`${e.ref}-${i}`}>
                  <td>{e.date.toLocaleDateString('en-GB')}</td>
                  <td className="num text-[10.5px]">{e.ref}</td>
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

        <section className="mt-12 grid grid-cols-2 gap-10 text-[10.5px]">
          {['Prepared by (Accounts)', 'Acknowledged by Supplier'].map((label) => (
            <div key={label}>
              <div className="h-12 border-b border-cfo-ink" />
              <p className="mt-1 font-semibold text-cfo-ink">{label}</p>
              <p className="text-cfo-muted">Name, signature &amp; date</p>
            </div>
          ))}
        </section>
      </PluckLetterheadWebSheet>
    </>
  );
}
