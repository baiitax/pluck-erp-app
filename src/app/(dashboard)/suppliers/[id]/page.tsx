import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BsArrowLeft } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PrintButton from '@/components/ui/PrintButton';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { computeSupplierLedger } from '@/services/supplier-ledger-engine';
import { kgFormat, moneyNGN, moneyCompact } from '@/lib/money';

export const metadata: Metadata = { title: 'Supplier Statement' };

async function getSupplier(id: string) {
  const s = await db.supplier.findUnique({
    where: { id },
    select: {
      id: true, name: true, legacySupplierCode: true, contactName: true, phone: true, email: true, city: true, state: true,
      bankName: true, bankAccountName: true, bankAccountNumber: true, isActive: true,
      supplierAdvances: { orderBy: { transactionDate: 'asc' }, select: { id: true, transactionRef: true, entryType: true, amountNgn: true, transactionDate: true, description: true, product: { select: { name: true } } } },
      stockPurchases: { orderBy: { purchaseDate: 'asc' }, select: { id: true, stockRef: true, purchaseDate: true, totalNgn: true, qtyKg: true, status: true, product: { select: { name: true } } } },
    },
  });
  if (!s) return null;
  const ledger = computeSupplierLedger(
    s.supplierAdvances.map((a) => ({ id: a.id, transactionRef: a.transactionRef, entryType: a.entryType, amountNgn: a.amountNgn.toString(), transactionDate: a.transactionDate, description: a.description })),
    s.stockPurchases.map((p) => ({ id: p.id, stockRef: p.stockRef, purchaseDate: p.purchaseDate, totalNgn: p.totalNgn.toString(), qtyKg: p.qtyKg.toString(), status: p.status })),
  );
  const ref = new Map<string, { product?: string | null; qty?: string; status?: string }>();
  for (const a of s.supplierAdvances) ref.set(a.transactionRef, { product: a.product?.name ?? null });
  for (const p of s.stockPurchases) ref.set(p.stockRef, { product: p.product.name, qty: kgFormat(p.qtyKg), status: p.status });
  return { s, ledger, ref };
}

export default async function SupplierStatementPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePermissionOrRedirect('stock.read');
  const { id } = await params;
  const res = await runQuery(() => getSupplier(id), 'SupplierStatement');
  if (!res.ok) return <DataUnavailable message="Supplier statement could not be loaded." detail={res.error} />;
  if (!res.data) notFound();
  const { s, ledger, ref } = res.data;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Supplier Statement"
        title={s.name}
        description={`${s.legacySupplierCode ? `Legacy code ${s.legacySupplierCode} · ` : ''}${[s.city, s.state].filter(Boolean).join(', ')} · Advances and approved deliveries interleaved chronologically.`}
        printTitle={`Supplier Statement — ${s.name}`}
        actions={
          <>
            <Link href="/suppliers" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink no-print"><BsArrowLeft size={13} aria-hidden /> Suppliers</Link>
            <PrintButton />
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Prepaid Advance (Asset)" value={moneyNGN(ledger.prepaidAdvanceNgn)} tone="text-cfo-green" />
        <Stat label="Trade Creditor (Liability)" value={moneyNGN(ledger.tradeCreditorNgn)} tone="text-cfo-orange" />
        <Stat label="Net Advances Disbursed" value={moneyNGN(ledger.totalAdvancesNetNgn)} />
        <Stat label="Approved Deliveries" value={`${moneyCompact(ledger.totalDeliveredNgn, 'NGN')} · ${kgFormat(ledger.totalDeliveredKg)}`} />
      </div>

      {ledger.exceptions.length > 0 && (
        <div className="cfo-card border-cfo-orange/40 bg-cfo-orange-soft px-4 py-3 text-[12px]">
          {ledger.exceptions.map((e, i) => <p key={i} className="font-semibold text-cfo-orange">{e}</p>)}
        </div>
      )}

      <section className="cfo-card overflow-x-auto print:overflow-visible">
        <header className="border-b border-cfo-line px-4 py-3">
          <h3 className="text-[13px] font-bold text-cfo-ink">Interleaved Statement</h3>
          <p className="text-[11px] text-cfo-muted">Runs from first advance/delivery. Advance and creditor balances are tracked independently.</p>
        </header>
        <table className="cfo-table">
          <thead>
            <tr>
              <th>Date</th><th>Ref</th><th>Kind</th><th>Detail</th>
              <th className="text-right">Advance</th><th className="text-right">Delivered</th>
              <th className="text-right">Advance balance</th><th className="text-right">Creditor balance</th>
            </tr>
          </thead>
          <tbody>
            {ledger.statement.length === 0 && (
              <tr><td colSpan={8} className="py-8 text-center text-[12px] text-cfo-muted">No advances or approved deliveries yet.</td></tr>
            )}
            {ledger.statement.map((e, i) => {
              const meta = ref.get(e.ref);
              return (
                <tr key={`${e.ref}-${i}`}>
                  <td className="whitespace-nowrap">{e.date.toLocaleDateString('en-GB')}</td>
                  <td className="font-mono text-[11px] font-semibold">{e.ref}</td>
                  <td><Pill status={e.kind === 'ADVANCE' ? 'SUBMITTED' : 'APPROVED'} /></td>
                  <td className="text-[11.5px] text-cfo-muted">{meta?.product ?? e.description}{meta?.qty ? ` · ${meta.qty}` : ''}</td>
                  <td className="cfo-num text-cfo-green">{e.advanceDeltaNgn.gt(0) ? moneyNGN(e.advanceDeltaNgn) : e.advanceDeltaNgn.lt(0) ? moneyNGN(e.advanceDeltaNgn) : '—'}</td>
                  <td className="cfo-num text-cfo-orange">{e.creditorDeltaNgn.gt(0) ? moneyNGN(e.creditorDeltaNgn) : '—'}</td>
                  <td className="cfo-num font-semibold">{moneyCompact(e.advanceBalanceNgn, 'NGN')}</td>
                  <td className="cfo-num font-semibold">{moneyCompact(e.creditorBalanceNgn, 'NGN')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <p className="text-[11px] text-cfo-muted">Bank on file: {[s.bankName, s.bankAccountName, s.bankAccountNumber].filter(Boolean).join(' · ') || '—'}</p>
    </div>
  );
}

function Stat({ label, value, tone = 'text-cfo-ink' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="cfo-card cfo-card-pad">
      <p className="cfo-kpi-label">{label}</p>
      <p className={`mt-1 text-[17px] font-bold tabular ${tone}`}>{value}</p>
    </div>
  );
}

