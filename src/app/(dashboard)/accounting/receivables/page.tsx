import type { Metadata } from 'next';
import Link from 'next/link';

import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import {
  ApproveInvoiceForm,
  CustomerCreditNoteDrawer,
  NewInvoiceDrawer,
  RecordReceiptDrawer,
  type GlAccountOption,
  type PartyOption,
  type TaxCodeOption,
} from '@/components/accounting/AccountingDrawers';
import ReportExportMenu from '@/components/accounting/ReportExportMenu';
import { requireAccountingOrRedirect, sessionCan } from '@/lib/session';
import { db } from '@/lib/db';
import { toDecimal } from '@/lib/money';
import { todayIso } from '@/lib/dates';

export const metadata: Metadata = { title: 'Receivables' };

/**
 * `/accounting/receivables` — accounting invoices, receipts and credit notes.
 *
 * An invoice is drafted by the ACCOUNTANT and approved (posted) by the CFO or
 * Director. Approval recognises revenue: Dr Trade Receivables (gross) /
 * Cr Revenue lines + Cr Output VAT + Dr WHT Credit Receivable. A receipt
 * debits the bank and clears the receivable; a customer credit note reduces it.
 */
export default async function ReceivablesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; invoice?: string }>;
}) {
  const session = await requireAccountingOrRedirect();
  const canApprove = sessionCan(session, 'accounting.approve');
  const sp = await searchParams;
  const status = sp.status ?? '';

  const [customers, accounts, taxCodes, invoices, banks] = await Promise.all([
    db.customer.findMany({ orderBy: { buyerName: 'asc' }, take: 300, select: { id: true, buyerName: true, companyName: true } }),
    db.glAccount.findMany({ where: { isActive: true }, orderBy: { accountCode: 'asc' }, select: { id: true, accountCode: true, name: true, accountType: true, isControlAccount: true } }),
    db.taxCode.findMany({ where: { isActive: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, taxKind: true, ratePct: true } }),
    db.accountingInvoice.findMany({
      where: status ? { status: status as never } : {},
      orderBy: [{ invoiceDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      include: { customer: { select: { buyerName: true, companyName: true } } },
    }),
    db.bankAccount.findMany({ where: { isActive: true }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, accountNumber: true } }),
  ]);

  const customerOptions: PartyOption[] = customers.map((c) => ({ id: c.id, label: c.companyName ? `${c.companyName} (${c.buyerName})` : c.buyerName }));
  const accountsList: GlAccountOption[] = accounts.map((a) => ({ id: a.id, accountCode: a.accountCode, name: a.name, accountType: a.accountType, isControlAccount: a.isControlAccount }));
  const taxList: TaxCodeOption[] = taxCodes.map((t) => ({ id: t.id, code: t.code, name: t.name, taxKind: t.taxKind, ratePct: String(t.ratePct) }));
  const bankOptions = banks.map((b) => ({ id: b.id, label: `${b.bankName} · ${b.accountNumber}` }));

  const outstandingOf = (inv: typeof invoices[number]) => toDecimal(inv.grossTotalAmount).minus(toDecimal(inv.amountReceived)).minus(toDecimal(inv.creditsApplied));
  const totalOutstanding = invoices.reduce((s, i) => (i.status === 'OPEN' || i.status === 'PARTIALLY_PAID' ? s.plus(outstandingOf(i)) : s), toDecimal(0));

  const csvHref = `/api/accounting/export?report=ar-aging&endDate=${todayIso()}`;
  const pdfHref = `/api/pdf/accounting/accounting-invoice?endDate=${todayIso()}`;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Accounts receivable"
        title="Receivables"
        description="Customer invoices, receipts and credit notes. Revenue is recognised on approval; a receipt clears the receivable against the bank."
        actions={<ReportExportMenu csvHref={csvHref} pdfHref={pdfHref} label="AR aging" />}
        primaryAction={<NewInvoiceDrawer customers={customerOptions} accounts={accountsList} taxCodes={taxList} />}
      />

      <section className="grid gap-3 sm:grid-cols-3">
        <Stat label="Invoices in view" value={String(invoices.length)} />
        <Stat label="Total outstanding" value={`₦${totalOutstanding.toFixed(2)}`} strong />
        <Stat label="Overdue (status OPEN)" value={String(invoices.filter((i) => i.status === 'OPEN').length)} />
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-[#111C09]">Accounting invoices</h2>
          <nav className="flex flex-wrap gap-1.5" aria-label="Invoice status filter">
            {[{ v: '', l: 'All' }, { v: 'PENDING_APPROVAL', l: 'Pending approval' }, { v: 'OPEN', l: 'Open' }, { v: 'PARTIALLY_PAID', l: 'Partially paid' }, { v: 'PAID', l: 'Paid' }, { v: 'VOIDED', l: 'Voided' }].map((t) => (
              <Link key={t.l} href={t.v ? `/accounting/receivables?status=${t.v}` : '/accounting/receivables'} className={`inline-flex h-7 items-center rounded-md px-2 text-[11px] font-semibold ${status === t.v ? 'bg-[#111C09] text-white' : 'border border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{t.l}</Link>
            ))}
          </nav>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Invoice ref', 'Customer', 'Date', 'Due', 'Subtotal', 'VAT', 'WHT rec.', 'Gross', 'Received', 'Outstanding', 'Status', ''].map((h) => (
                  <th key={h} className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Subtotal', 'VAT', 'WHT rec.', 'Gross', 'Received', 'Outstanding'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {invoices.map((inv) => {
                const outstanding = outstandingOf(inv);
                return (
                  <tr key={inv.id} id={`invoice-${inv.id}`} className={`hover:bg-[#F9FBF8] ${sp.invoice === inv.id ? 'bg-[#EFF3ED]' : ''}`}>
                    <td className="px-3 py-2 font-mono text-[11.5px] font-semibold text-[#2C4418]">{inv.invoiceRef}</td>
                    <td className="px-3 py-2 text-[12px] text-slate-800">{inv.customer.companyName ?? inv.customer.buyerName}</td>
                    <td className="px-3 py-2 text-[11.5px] tabular-nums text-slate-500">{inv.invoiceDate.toISOString().slice(0, 10)}</td>
                    <td className="px-3 py-2 text-[11.5px] tabular-nums text-slate-500">{inv.dueDate.toISOString().slice(0, 10)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums text-slate-700">₦{toDecimal(inv.subtotalAmount).toFixed(2)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums text-slate-700">₦{toDecimal(inv.vatAmount).toFixed(2)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums text-slate-700">₦{toDecimal(inv.whtReceivableAmount).toFixed(2)}</td>
                    <td className="num px-3 py-2 text-right text-[12px] font-semibold tabular-nums text-slate-900">₦{toDecimal(inv.grossTotalAmount).toFixed(2)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums text-slate-700">₦{toDecimal(inv.amountReceived).toFixed(2)}</td>
                    <td className="num px-3 py-2 text-right text-[12px] font-semibold tabular-nums text-[#2C4418]">₦{outstanding.toFixed(2)}</td>
                    <td className="px-3 py-2"><Pill status={inv.status} /></td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {canApprove && inv.status === 'PENDING_APPROVAL' && <ApproveInvoiceForm accountingInvoiceId={inv.id} />}
                        {(inv.status === 'OPEN' || inv.status === 'PARTIALLY_PAID') && (
                          <RecordReceiptDrawer accountingInvoiceId={inv.id} invoiceRef={inv.invoiceRef} outstanding={outstanding.toFixed(2)} banks={bankOptions} />
                        )}
                        {canApprove && (inv.status === 'OPEN' || inv.status === 'PARTIALLY_PAID') && <CustomerCreditNoteDrawer accountingInvoiceId={inv.id} invoiceRef={inv.invoiceRef} />}
                        {(inv.status === 'OPEN' || inv.status === 'PARTIALLY_PAID' || inv.status === 'PAID') && (
                          <a href={`/api/pdf/accounting/accounting-invoice?invoiceId=${inv.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-7 items-center rounded-md border border-slate-300 px-2 text-[11px] font-bold text-slate-600 hover:bg-slate-50">Invoice PDF</a>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {invoices.length === 0 && (
                <tr><td colSpan={12} className="px-4 py-10 text-center text-[12.5px] text-slate-400">No accounting invoices yet. Draft one above.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${strong ? 'border-[#2C4418]/30 bg-[#EFF3ED]' : 'border-slate-200 bg-white'}`}>
      <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">{label}</p>
      <p className={`num mt-1 text-[16px] font-bold tabular-nums ${strong ? 'text-[#2C4418]' : 'text-[#111C09]'}`}>{value}</p>
    </div>
  );
}
