/**
 * GET /api/accounting/bank-feeds/vouchers?type=VENDOR_BILL&amount=45000.00
 *
 * Feeds the inline triage panel's Match mode: the open sub-ledger vouchers a
 * statement line can settle, with the outstanding balance of each. When the
 * statement line has a bank fee carved out, the caller passes the net amount
 * (`amount`) instead of the gross so the voucher matches what actually reached
 * the supplier.
 *
 * Read-only; auth-gated to the three accounting roles.
 */

import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { money, toDecimal } from '@/lib/money';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function fmt(v: string): string {
  return `₦${Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'Not authenticated' }, { status: 401 });
  if (!['DIRECTOR', 'CFO', 'ACCOUNTANT'].includes(user.role)) {
    return NextResponse.json({ ok: false, error: 'Accounting roles only' }, { status: 403 });
  }

  const url = new URL(request.url);
  const type = (url.searchParams.get('type') ?? 'VENDOR_BILL').toUpperCase();
  const target = url.searchParams.get('amount');
  const wanted = target ? money(target) : null;

  if (type === 'VENDOR_BILL') {
    const bills = await db.vendorBill.findMany({
      where: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PENDING_APPROVAL'] } },
      orderBy: [{ dueDate: 'asc' }],
      take: 60,
      include: { supplier: { select: { name: true } } },
    });
    const rows = bills
      .map((b) => {
        const outstanding = money(b.netPayableToVendor).minus(money(b.amountPaid)).minus(money(b.creditsApplied));
        return { b, outstanding };
      })
      .filter(({ outstanding }) => outstanding.gt(0))
      .map(({ b, outstanding }) => ({
        id: b.id,
        label: `${b.billRef} · ${b.supplier.name}`,
        detail: `due ${b.dueDate.toISOString().slice(0, 10)}${b.vendorInvoiceNo ? ` · invoice ${b.vendorInvoiceNo}` : ''} · outstanding ${fmt(outstanding.toFixed(2))}`,
        outstanding: outstanding.toFixed(2),
        exact: wanted ? outstanding.eq(wanted) : false,
      }))
      .sort((a, b) => Number(b.exact) - Number(a.exact) || Number(a.outstanding) - Number(b.outstanding));
    return NextResponse.json({ ok: true, vouchers: rows });
  }

  if (type === 'CORPORATE_PAYABLE') {
    const payables = await db.corporatePayable.findMany({
      where: { status: { in: ['OUTSTANDING', 'PARTIALLY_SETTLED'] } },
      orderBy: [{ dueDate: 'asc' }],
      take: 60,
      include: { settlements: { select: { amountNgn: true } } },
    });
    const rows = payables
      .map((p) => {
        const settled = p.settlements.reduce((s, x) => s.plus(x.amountNgn), toDecimal(0));
        const outstanding = money(p.principalNgn).plus(money(p.markupNgn)).minus(settled);
        return { p, outstanding };
      })
      .filter(({ outstanding }) => outstanding.gt(0))
      .map(({ p, outstanding }) => ({
        id: p.id,
        label: `${p.payableRef} · ${p.creditorName}`,
        detail: `principal ${fmt(money(p.principalNgn).toFixed(2))}${money(p.markupNgn).gt(0) ? ` + markup ${fmt(money(p.markupNgn).toFixed(2))}` : ''} · outstanding ${fmt(outstanding.toFixed(2))}`,
        outstanding: outstanding.toFixed(2),
        exact: wanted ? outstanding.eq(wanted) : false,
      }))
      .sort((a, b) => Number(b.exact) - Number(a.exact) || Number(a.outstanding) - Number(b.outstanding));
    return NextResponse.json({ ok: true, vouchers: rows });
  }

  if (type === 'ACCOUNTING_INVOICE') {
    const invoices = await db.accountingInvoice.findMany({
      where: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PENDING_APPROVAL'] } },
      orderBy: [{ dueDate: 'asc' }],
      take: 60,
      include: { customer: { select: { buyerName: true, companyName: true } } },
    });
    const rows = invoices
      .map((inv) => {
        const outstanding = money(inv.netReceivableToCompany).minus(money(inv.amountReceived)).minus(money(inv.creditsApplied));
        return { inv, outstanding };
      })
      .filter(({ outstanding }) => outstanding.gt(0))
      .map(({ inv, outstanding }) => ({
        id: inv.id,
        label: `${inv.invoiceRef} · ${inv.customer.companyName ?? inv.customer.buyerName}`,
        detail: `due ${inv.dueDate.toISOString().slice(0, 10)} · outstanding ${fmt(outstanding.toFixed(2))}`,
        outstanding: outstanding.toFixed(2),
        exact: wanted ? outstanding.eq(wanted) : false,
      }))
      .sort((a, b) => Number(b.exact) - Number(a.exact) || Number(a.outstanding) - Number(b.outstanding));
    return NextResponse.json({ ok: true, vouchers: rows });
  }

  if (type === 'PURCHASE_ORDER') {
    const pos = await db.purchaseOrder.findMany({
      where: { paymentStatus: { in: ['UNPAID', 'PARTIALLY_PAID'] } },
      orderBy: [{ poDate: 'asc' }],
      take: 60,
    });
    const customerIds = [...new Set(pos.map((po) => po.customerId))];
    const customerRows = await db.customer.findMany({ where: { id: { in: customerIds } }, select: { id: true, buyerName: true, companyName: true } });
    const custById = new Map(customerRows.map((c) => [c.id, c]));
    const rows = pos.map((po) => ({
      id: po.id,
      label: `${po.poNumber} · ${custById.get(po.customerId)?.companyName ?? custById.get(po.customerId)?.buyerName ?? 'customer'}`,
      detail: `PO date ${po.poDate.toISOString().slice(0, 10)} · ${fmt(money(po.totalAmount).toFixed(2))} ${po.currency} · ${po.paymentStatus.replaceAll('_', ' ').toLowerCase()}`,
      outstanding: money(po.totalAmount).toFixed(2),
      exact: wanted ? money(po.totalAmount).eq(wanted) : false,
    }));
    return NextResponse.json({ ok: true, vouchers: rows });
  }

  if (type === 'IMPREST_ACCOUNT') {
    const imprests = await db.imprestAccount.findMany({
      orderBy: { accountCode: 'asc' },
      take: 50,
      select: { id: true, accountCode: true, custodianName: true, location: true },
    });
    return NextResponse.json({
      ok: true,
      vouchers: [],
      imprests: imprests.map((im) => ({ id: im.id, label: `${im.accountCode} · ${im.custodianName} · ${im.location}` })),
    });
  }

  return NextResponse.json({ ok: false, error: `Unknown voucher type ${type}` }, { status: 400 });
}
