import type { Metadata } from 'next';
import Link from 'next/link';

import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import {
  ApproveVendorBillForm,
  NewVendorBillDrawer,
  PayBillsDrawer,
  VendorCreditNoteDrawer,
  type GlAccountOption,
  type PartyOption,
  type TaxCodeOption,
} from '@/components/accounting/AccountingDrawers';
import ReportExportMenu from '@/components/accounting/ReportExportMenu';
import { requireAccountingOrRedirect, sessionCan } from '@/lib/session';
import { db } from '@/lib/db';
import { money, toDecimal } from '@/lib/money';
import { todayIso } from '@/lib/dates';
import { guardForRequest, loadGuardContext } from '@/services/fpa/pre-spend';

export const metadata: Metadata = { title: 'Payables' };

/**
 * `/accounting/payables` — vendor bills, approval, payment release, credit notes.
 *
 * Maker-checker: a bill is drafted (PENDING_APPROVAL) by the ACCOUNTANT and
 * approved (posted to the GL) by the CFO or Director. Payment release is a
 * CFO/DIRECTOR action and row-locks each bill so concurrent payments cannot
 * overpay it. A vendor credit note likewise needs the approver.
 */
export default async function PayablesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; bill?: string }>;
}) {
  const session = await requireAccountingOrRedirect();
  const canApprove = sessionCan(session, 'accounting.approve');
  const sp = await searchParams;
  const status = sp.status ?? '';

  const [suppliers, accounts, taxCodes, bills, banks] = await Promise.all([
    db.supplier.findMany({ orderBy: { name: 'asc' }, take: 300, select: { id: true, name: true } }),
    db.glAccount.findMany({ where: { isActive: true }, orderBy: { accountCode: 'asc' }, select: { id: true, accountCode: true, name: true, accountType: true, isControlAccount: true } }),
    db.taxCode.findMany({ where: { isActive: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, taxKind: true, ratePct: true } }),
    db.vendorBill.findMany({
      where: status ? { status: status as never } : {},
      orderBy: [{ billDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      include: { supplier: { select: { id: true, name: true } }, lines: { select: { id: true, glAccountId: true, division: true, lineSubtotal: true } } },
    }),
    db.bankAccount.findMany({ where: { isActive: true }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, accountNumber: true } }),
  ]);

  const supplierOptions: PartyOption[] = suppliers.map((s) => ({ id: s.id, label: s.name }));
  const accountsList: GlAccountOption[] = accounts.map((a) => ({ id: a.id, accountCode: a.accountCode, name: a.name, accountType: a.accountType, isControlAccount: a.isControlAccount }));
  const taxList: TaxCodeOption[] = taxCodes.map((t) => ({ id: t.id, code: t.code, name: t.name, taxKind: t.taxKind, ratePct: String(t.ratePct) }));
  const bankOptions = banks.map((b) => ({ id: b.id, label: `${b.bankName} · ${b.accountNumber}` }));

  const outstandingOf = (b: typeof bills[number]) => toDecimal(b.netPayableToVendor).minus(toDecimal(b.amountPaid)).minus(toDecimal(b.creditsApplied));
  // Group open bills by supplier so the pay drawer can list them.
  const billsBySupplier = new Map<string, typeof bills>();
  for (const b of bills) {
    if (b.status === 'OPEN' || b.status === 'PARTIALLY_PAID') {
      if (!billsBySupplier.has(b.supplierId)) billsBySupplier.set(b.supplierId, []);
      billsBySupplier.get(b.supplierId)!.push(b);
    }
  }

  const totalOutstanding = bills.reduce((s, b) => (b.status === 'OPEN' || b.status === 'PARTIALLY_PAID' ? s.plus(outstandingOf(b)) : s), toDecimal(0));

  //  Pre-spend budget guard for bills awaiting approval: annotate each pending
  //  bill with the budget verdict on its largest expense line so the approver
  //  sees the overrun BEFORE they post the bill to the GL.
  const pendingBillIds = bills.filter((b) => b.status === 'PENDING_APPROVAL').map((b) => b.id);
  const billGuards = new Map<string, { status: string; message: string; allow: boolean }>();
  if (pendingBillIds.length > 0) {
    try {
      const guardCtx = await loadGuardContext(new Date().getUTCFullYear());
      const glById = new Map((await db.glAccount.findMany({ where: { id: { in: bills.flatMap((b) => b.lines.map((l) => l.glAccountId)) } }, select: { id: true, accountCode: true } })).map((g) => [g.id, g.accountCode] as const));
      for (const b of bills) {
        if (b.status !== 'PENDING_APPROVAL' || b.lines.length === 0) continue;
        let top = b.lines[0]!;
        for (const l of b.lines) if (toDecimal(l.lineSubtotal).gt(toDecimal(top.lineSubtotal))) top = l;
        const code = glById.get(top.glAccountId) ?? null;
        const g = guardForRequest(guardCtx, { glAccountCode: code, division: top.division, amountNgn: toDecimal(top.lineSubtotal) });
        billGuards.set(b.id, { status: g.status, message: g.message, allow: g.allow });
      }
    } catch {
      // A guard failure must never block the payables page.
    }
  }

  const csvHref = `/api/accounting/export?report=ap-aging&endDate=${todayIso()}`;
  const pdfHref = `/api/pdf/accounting/vendor-bill-voucher?endDate=${todayIso()}`;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Accounts payable"
        title="Payables"
        description="Every vendor bill with its VAT and WHT split. A bill posts Dr Expense + Dr Input VAT = Cr Net Payable + Cr WHT Payable on approval; payment release row-locks each bill."
        actions={<ReportExportMenu csvHref={csvHref} pdfHref={pdfHref} label="AP aging" />}
        primaryAction={<NewVendorBillDrawer suppliers={supplierOptions} accounts={accountsList} taxCodes={taxList} />}
      />

      <section className="grid gap-3 sm:grid-cols-3">
        <Stat label="Bills in view" value={String(bills.length)} />
        <Stat label="Total net outstanding" value={`₦${totalOutstanding.toFixed(2)}`} strong />
        <Stat label="Suppliers with open bills" value={String(billsBySupplier.size)} />
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-[#111C09]">Vendor bills</h2>
          <nav className="flex flex-wrap gap-1.5" aria-label="Bill status filter">
            {[{ v: '', l: 'All' }, { v: 'PENDING_APPROVAL', l: 'Pending approval' }, { v: 'OPEN', l: 'Open' }, { v: 'PARTIALLY_PAID', l: 'Partially paid' }, { v: 'PAID', l: 'Paid' }, { v: 'VOIDED', l: 'Voided' }].map((t) => (
              <Link key={t.l} href={t.v ? `/accounting/payables?status=${t.v}` : '/accounting/payables'} className={`inline-flex h-7 items-center rounded-md px-2 text-[11px] font-semibold ${status === t.v ? 'bg-[#111C09] text-white' : 'border border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{t.l}</Link>
            ))}
          </nav>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Bill ref', 'Vendor', 'Date', 'Due', 'Subtotal', 'VAT', 'WHT', 'Net payable', 'Paid', 'Outstanding', 'Status', ''].map((h) => (
                  <th key={h} className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Subtotal', 'VAT', 'WHT', 'Net payable', 'Paid', 'Outstanding'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bills.map((b) => {
                const outstanding = outstandingOf(b);
                const supplierBills = billsBySupplier.get(b.supplierId) ?? [];
                return (
                  <tr key={b.id} id={`bill-${b.id}`} className={`hover:bg-[#F9FBF8] ${sp.bill === b.id ? 'bg-[#EFF3ED]' : ''}`}>
                    <td className="px-3 py-2 font-mono text-[11.5px] font-semibold text-[#2C4418]">{b.billRef}</td>
                    <td className="px-3 py-2 text-[12px] text-slate-800">{b.supplier.name}</td>
                    <td className="px-3 py-2 text-[11.5px] tabular-nums text-slate-500">{b.billDate.toISOString().slice(0, 10)}</td>
                    <td className="px-3 py-2 text-[11.5px] tabular-nums text-slate-500">{b.dueDate.toISOString().slice(0, 10)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums text-slate-700">₦{toDecimal(b.subtotalAmount).toFixed(2)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums text-slate-700">₦{toDecimal(b.vatAmount).toFixed(2)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums text-slate-700">₦{toDecimal(b.whtDeductedAmount).toFixed(2)}</td>
                    <td className="num px-3 py-2 text-right text-[12px] font-semibold tabular-nums text-slate-900">₦{toDecimal(b.netPayableToVendor).toFixed(2)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums text-slate-700">₦{toDecimal(b.amountPaid).toFixed(2)}</td>
                    <td className="num px-3 py-2 text-right text-[12px] font-semibold tabular-nums text-[#2C4418]">₦{outstanding.toFixed(2)}</td>
                    <td className="px-3 py-2">
                      <Pill status={b.status} />
                      {(() => {
                        const g = billGuards.get(b.id);
                        if (!g) return null;
                        const tone = g.status === 'OK' ? 'bg-emerald-100 text-emerald-800' : g.status === 'BLOCK' ? 'bg-rose-100 text-rose-700' : g.status === 'NO_BUDGET' ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800';
                        return <span className={`ml-1 inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-bold ${tone}`} title={g.message}>budget: {g.status}</span>;
                      })()}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {canApprove && b.status === 'PENDING_APPROVAL' && <ApproveVendorBillForm vendorBillId={b.id} />}
                        {canApprove && (b.status === 'OPEN' || b.status === 'PARTIALLY_PAID') && supplierBills.length > 0 && (
                          <PayBillsDrawer
                            supplierId={b.supplierId}
                            supplierLabel={b.supplier.name}
                            banks={bankOptions}
                            bills={supplierBills.map((sb) => ({ id: sb.id, billRef: sb.billRef, outstanding: outstandingOf(sb).toFixed(2) }))}
                          />
                        )}
                        {canApprove && (b.status === 'OPEN' || b.status === 'PARTIALLY_PAID') && <VendorCreditNoteDrawer vendorBillId={b.id} billRef={b.billRef} />}
                        {(b.status === 'OPEN' || b.status === 'PARTIALLY_PAID' || b.status === 'PAID') && (
                          <a href={`/api/pdf/accounting/vendor-bill-voucher?billId=${b.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-7 items-center rounded-md border border-slate-300 px-2 text-[11px] font-bold text-slate-600 hover:bg-slate-50">Voucher</a>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {bills.length === 0 && (
                <tr><td colSpan={12} className="px-4 py-10 text-center text-[12.5px] text-slate-400">No vendor bills yet. Draft one above.</td></tr>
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
