/**
 * ============================================================================
 *  ACCOUNTING PDF MODELS — the six accounting documents, as data
 *  ---------------------------------------------------------------------------
 *  Each builder calls the same financial-statements / tax engine the screen
 *  uses and returns an `AccountingPdfModel`, so the PDF and the on-screen
 *  figure cannot disagree.
 *
 *    trial-balance                   — Dr = Cr proof + full account list
 *    general-ledger-register         — one account's register for the window
 *    financial-statements-pack       — P&L + Balance Sheet + indirect Cash Flow
 *    bank-reconciliation-certificate — a completed reconciliation with the
 *                                      statement/cleared/difference proof
 *    vendor-bill-voucher             — one approved vendor bill with VAT / WHT
 *    accounting-invoice              — one accounting invoice / credit note
 *    tax-vat-wht-schedule            — VAT return summary + WHT schedule
 * ============================================================================
 */

import { db } from '@/lib/db';
import { money, toDecimal } from '@/lib/money';
import {
  getAccountDrilldownLines, getApAging, getArAging, getBalanceSheet, getIndirectCashFlow, getProfitAndLoss, getTrialBalance,
  type DivisionFilter, type StatementFilters,
} from '@/services/accounting/financial-statements-engine';
import { getVatReturnSummary, getWhtSchedule } from '@/services/accounting/tax-engine';
import { DIVISIONS, DIVISION_LABEL } from '@/services/accounting/types';
import { monthEndIso, monthStartIso, todayIso } from '@/lib/dates';
import type { AccountingPdfModel } from '@/lib/pdf/accounting-report';

export const ACCOUNTING_PDF_TYPES = [
  'trial-balance',
  'general-ledger-register',
  'profit-loss',
  'balance-sheet',
  'cash-flow',
  'ar-aging',
  'ap-aging',
  'chart-of-accounts',
  'financial-statements-pack',
  'bank-reconciliation-certificate',
  'vendor-bill-voucher',
  'accounting-invoice',
  'tax-vat-wht-schedule',
] as const;
export type AccountingPdfType = (typeof ACCOUNTING_PDF_TYPES)[number];

export function isAccountingPdfType(v: string): v is AccountingPdfType {
  return (ACCOUNTING_PDF_TYPES as readonly string[]).includes(v);
}

const ngn = (v: string | number | { toFixed(n: number): string }): string => `₦${money(v as never).toFixed(2)}`;
void ngn;

function fmt(v: { toFixed(n: number): string }): string {
  return `${toDecimal(v as never).toFixed(2)}`;
}
void fmt;

function money2(v: unknown): string {
  return `₦${toDecimal(v as never).toFixed(2)}`;
}
void money2;

/** Base filters from the query string. */
export function parseFilters(searchParams: URLSearchParams): StatementFilters {
  const today = todayIso();
  const startDate = searchParams.get('startDate') ?? monthStartIso(today);
  const endDate = searchParams.get('endDate') ?? monthEndIso(today);
  const division = (['ALL_CONSOLIDATED', 'AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'].includes(searchParams.get('division') ?? '') ? searchParams.get('division')! : 'ALL_CONSOLIDATED') as DivisionFilter;
  const comparisonMode = (['NONE', 'PRIOR_PERIOD', 'PRIOR_YEAR', 'BUDGET'].includes(searchParams.get('comparisonMode') ?? '') ? searchParams.get('comparisonMode')! : 'NONE') as StatementFilters['comparisonMode'];
  return { startDate, endDate, division, comparisonMode, showZeroBalanceAccounts: searchParams.get('showZero') === '1' };
}

/** Build the model for a given accounting PDF type from the query string. */
export async function buildAccountingPdfModel(type: AccountingPdfType, searchParams: URLSearchParams): Promise<AccountingPdfModel> {
  const filters = parseFilters(searchParams);
  const dateLine = `${filters.startDate} → ${filters.endDate}`;
  switch (type) {
    case 'trial-balance': {
      const r = await getTrialBalance(filters);
      return {
        docType: 'TRIAL BALANCE',
        reference: `TB-${filters.startDate}-${filters.endDate}`,
        date: filters.endDate,
        blurb: `Trial balance proving the ledger balances for ${dateLine} (${filters.division.replaceAll('_', ' ')}).`,
        meta: [
          { label: 'Period', value: dateLine },
          { label: 'Division', value: filters.division === 'ALL_CONSOLIDATED' ? 'All (consolidated)' : DIVISION_LABEL[filters.division] },
          { label: 'Accounts', value: String(r.rows.length) },
        ],
        proof: { label: r.balanced ? 'Debits = Credits' : `Out of balance by ${money2(r.totals.periodDebit.minus(r.totals.periodCredit))}`, ok: r.balanced },
        sections: [{
          title: 'Totals',
          rows: [
            { label: 'Opening debits / credits', value: `${money2(r.totals.openingDebit)} / ${money2(r.totals.openingCredit)}` },
            { label: 'Period debits / credits', value: `${money2(r.totals.periodDebit)} / ${money2(r.totals.periodCredit)}` },
            { label: 'Closing debits / credits', value: `${money2(r.totals.closingDebit)} / ${money2(r.totals.closingCredit)}`, strong: true },
          ],
        }],
        table: {
          columns: [
            { key: 'code', header: 'Code', num: false }, { key: 'name', header: 'Account', num: false },
            { key: 'openingDr', header: 'Opening Dr', num: true }, { key: 'openingCr', header: 'Opening Cr', num: true },
            { key: 'periodDr', header: 'Period Dr', num: true }, { key: 'periodCr', header: 'Period Cr', num: true },
            { key: 'closingDr', header: 'Closing Dr', num: true }, { key: 'closingCr', header: 'Closing Cr', num: true },
          ],
          rows: r.rows.map((x) => ({
            code: x.code, name: x.name,
            openingDr: x.openingDebit.isZero() ? '—' : money2(x.openingDebit), openingCr: x.openingCredit.isZero() ? '—' : money2(x.openingCredit),
            periodDr: x.periodDebit.isZero() ? '—' : money2(x.periodDebit), periodCr: x.periodCredit.isZero() ? '—' : money2(x.periodCredit),
            closingDr: x.closingDebit.isZero() ? '—' : money2(x.closingDebit), closingCr: x.closingCredit.isZero() ? '—' : money2(x.closingCredit),
          })),
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)'],
      };
    }

    case 'general-ledger-register': {
      const accountId = searchParams.get('accountId') ?? '';
      if (!accountId) throw Object.assign(new Error('ACCOUNT_REQUIRED'), { code: 'BAD_REQUEST' });
      const r = await getAccountDrilldownLines({ accountId, startDate: filters.startDate, endDate: filters.endDate, division: filters.division });
      if (!r.account) throw Object.assign(new Error('ACCOUNT_NOT_FOUND'), { code: 'P2025' });
      return {
        docType: 'GENERAL LEDGER REGISTER',
        reference: `GL-${r.account.code}-${filters.startDate}-${filters.endDate}`,
        date: filters.endDate,
        blurb: `General ledger register for ${r.account.code} · ${r.account.name}, ${dateLine}.`,
        meta: [
          { label: 'Account', value: `${r.account.code} · ${r.account.name}` },
          { label: 'Division', value: filters.division === 'ALL_CONSOLIDATED' ? 'All (consolidated)' : DIVISION_LABEL[filters.division] },
          { label: 'Lines', value: String(r.lines.length) },
        ],
        sections: [{
          title: 'Balances',
          rows: [
            { label: 'Opening balance', value: money2(r.openingBalance) },
            { label: 'Closing balance', value: money2(r.closingBalance), strong: true },
          ],
        }],
        table: {
          columns: [
            { key: 'date', header: 'Date', num: false }, { key: 'ref', header: 'Journal', num: false }, { key: 'source', header: 'Source', num: false },
            { key: 'memo', header: 'Memo', num: false }, { key: 'debit', header: 'Debit', num: true }, { key: 'credit', header: 'Credit', num: true }, { key: 'running', header: 'Running', num: true },
          ],
          rows: r.lines.map((l) => ({
            date: l.entryDate.toISOString().slice(0, 10), ref: l.entryRef, source: l.sourceType.replaceAll('_', ' '),
            memo: (l.lineMemo ?? l.memo).slice(0, 60),
            debit: l.debit.isZero() ? '—' : money2(l.debit), credit: l.credit.isZero() ? '—' : money2(l.credit),
            running: money2(l.runningBalance),
          })),
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)'],
      };
    }

    case 'financial-statements-pack': {
      const [pl, bs, cf] = await Promise.all([getProfitAndLoss(filters), getBalanceSheet(filters), getIndirectCashFlow(filters)]);
      return {
        docType: 'FINANCIAL STATEMENTS',
        reference: `FS-${filters.startDate}-${filters.endDate}`,
        date: filters.endDate,
        blurb: `Financial statements pack: Profit & Loss, Balance Sheet and indirect Cash Flow for ${dateLine}.`,
        meta: [
          { label: 'Period', value: dateLine },
          { label: 'Division', value: filters.division === 'ALL_CONSOLIDATED' ? 'All (consolidated)' : DIVISION_LABEL[filters.division] },
        ],
        proof: { label: `Balance sheet ${bs.balanced ? 'balanced' : 'OUT OF BALANCE'} · Cash flow ${cf.identityHolds ? 'identity holds' : 'identity FAILED'}`, ok: bs.balanced && cf.identityHolds },
        sections: [
          {
            title: 'Profit & loss summary',
            rows: [
              { label: 'Revenue', value: money2(pl.totals.revenueTotal) },
              { label: 'Cost of sales', value: money2(pl.totals.cogsTotal) },
              { label: 'Gross profit', value: money2(pl.totals.grossProfitTotal), strong: true },
              { label: 'Operating expenses', value: money2(pl.totals.expenseTotal) },
              { label: 'Net profit', value: money2(pl.totals.netProfitTotal), strong: true },
            ],
          },
          {
            title: 'Balance sheet',
            rows: [
              { label: 'Total assets', value: money2(bs.totals.assetsTotal) },
              { label: 'Total liabilities', value: money2(bs.totals.liabilitiesTotal) },
              { label: 'Total equity (incl. current earnings)', value: money2(bs.totals.equityTotal.plus(bs.totals.currentPeriodEarnings)), strong: true },
              { label: 'Difference', value: money2(bs.totals.difference), strong: true },
            ],
          },
          {
            title: 'Indirect cash flow',
            rows: [
              { label: 'Opening cash', value: money2(cf.openingCash) },
              { label: 'Operating activities', value: money2(cf.operating.total) },
              { label: 'Investing activities', value: money2(cf.investing.total) },
              { label: 'Financing activities', value: money2(cf.financing.total) },
              { label: 'FX effect', value: money2(cf.fxEffect) },
              { label: 'Closing cash', value: money2(cf.closingCash), strong: true },
            ],
          },
        ],
        table: {
          columns: [{ key: 'label', header: 'P&L line', num: false }, ...DIVISIONS.map((d) => ({ key: d, header: DIVISION_LABEL[d], num: true })), { key: 'total', header: 'Consolidated', num: true }],
          rows: [
            ...[...pl.revenue, ...pl.otherIncome, ...pl.cogs, ...pl.expenses, ...pl.otherExpenses].map((x) => ({
              label: `${x.code} ${x.name}`,
              AGRO_EXPORT: money2(x.byDivision.AGRO_EXPORT), POULTRY_FARM: money2(x.byDivision.POULTRY_FARM), CORPORATE_HQ: money2(x.byDivision.CORPORATE_HQ),
              total: money2(x.total),
            })),
            {
              label: 'NET PROFIT',
              AGRO_EXPORT: money2(pl.totals.netProfitByDivision.AGRO_EXPORT), POULTRY_FARM: money2(pl.totals.netProfitByDivision.POULTRY_FARM), CORPORATE_HQ: money2(pl.totals.netProfitByDivision.CORPORATE_HQ),
              total: money2(pl.totals.netProfitTotal),
            },
          ],
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)'],
      };
    }

    case 'bank-reconciliation-certificate': {
      const id = searchParams.get('id') ?? '';
      if (!id) throw Object.assign(new Error('RECONCILIATION_REQUIRED'), { code: 'BAD_REQUEST' });
      const rec = await db.bankReconciliation.findUnique({
        where: { id },
        include: { bankAccount: { select: { bankName: true, accountName: true, accountNumber: true, currency: true } } },
      });
      if (!rec) throw Object.assign(new Error('RECONCILIATION_NOT_FOUND'), { code: 'P2025' });
      const diff = toDecimal(rec.difference);
      return {
        docType: 'BANK RECONCILIATION CERTIFICATE',
        reference: rec.reconciliationRef,
        date: rec.statementEndDate.toISOString().slice(0, 10),
        blurb: `Certificate that ${rec.bankAccount.bankName} (${rec.bankAccount.accountNumber}) was reconciled to its statement for ${rec.statementStartDate.toISOString().slice(0, 10)} → ${rec.statementEndDate.toISOString().slice(0, 10)}.`,
        meta: [
          { label: 'Bank account', value: `${rec.bankAccount.bankName} · ${rec.bankAccount.accountNumber}` },
          { label: 'Statement period', value: `${rec.statementStartDate.toISOString().slice(0, 10)} → ${rec.statementEndDate.toISOString().slice(0, 10)}` },
          { label: 'Status', value: rec.status },
        ],
        proof: { label: diff.isZero() ? 'Difference ₦0.00' : `Difference ${money2(diff)}`, ok: diff.isZero() },
        sections: [{
          title: 'Reconciliation statement',
          rows: [
            { label: 'Opening cleared balance', value: money2(rec.openingClearedBalance) },
            { label: 'Statement ending balance', value: money2(rec.statementEndingBalance) },
            { label: 'Cleared balance', value: money2(rec.clearedBalance) },
            { label: 'Difference', value: money2(rec.difference), strong: true },
          ],
        }],
        signatures: ['Prepared by (Accountant)', 'Reviewed by (CFO / Director)'],
      };
    }

    case 'vendor-bill-voucher': {
      const billId = searchParams.get('billId') ?? '';
      if (!billId) {
        // No specific bill — render an AP aging voucher schedule instead.
        const aging = await (await import('@/services/accounting/financial-statements-engine')).getApAging(filters);
        return {
          docType: 'VENDOR BILL VOUCHER',
          reference: `AP-AGING-${filters.endDate}`,
          date: filters.endDate,
          blurb: `Accounts payable aging schedule as at ${filters.endDate}.`,
          meta: [{ label: 'As at', value: filters.endDate }, { label: 'Open bills', value: String(aging.rows.length) }],
          sections: [{
            title: 'Aging totals',
            rows: [
              { label: 'Current', value: money2(aging.buckets.CURRENT) },
              { label: '1–30 days', value: money2(aging.buckets['1_30']) },
              { label: '31–60 days', value: money2(aging.buckets['31_60']) },
              { label: '61–90 days', value: money2(aging.buckets['61_90']) },
              { label: '90+ days', value: money2(aging.buckets.OVER_90) },
              { label: 'Total outstanding', value: money2(aging.total), strong: true },
            ],
          }],
          table: {
            columns: [
              { key: 'vendor', header: 'Vendor', num: false }, { key: 'ref', header: 'Bill', num: false }, { key: 'due', header: 'Due', num: false },
              { key: 'days', header: 'Days overdue', num: true }, { key: 'outstanding', header: 'Outstanding', num: true }, { key: 'bucket', header: 'Bucket', num: false },
            ],
            rows: aging.rows.map((r) => ({
              vendor: r.partyName.slice(0, 36), ref: r.documentRef, due: r.dueDate.toISOString().slice(0, 10),
              days: String(r.daysOverdue), outstanding: money2(r.outstanding), bucket: r.bucket.replaceAll('_', ' '),
            })),
          },
          signatures: ['Prepared by (Accountant)'],
        };
      }
      const bill = await db.vendorBill.findUnique({
        where: { id: billId },
        include: { supplier: { select: { name: true } }, lines: { include: { glAccount: { select: { accountCode: true, name: true } }, vatTaxCode: { select: { code: true } }, whtTaxCode: { select: { code: true } } } } },
      });
      if (!bill) throw Object.assign(new Error('BILL_NOT_FOUND'), { code: 'P2025' });
      return {
        docType: 'VENDOR BILL VOUCHER',
        reference: bill.billRef,
        date: bill.billDate.toISOString().slice(0, 10),
        blurb: `Vendor bill voucher — ${bill.supplier.name}, payable net of withholding tax.`,
        meta: [
          { label: 'Vendor', value: bill.supplier.name },
          { label: 'Vendor invoice no.', value: bill.vendorInvoiceNo ?? '—' },
          { label: 'Bill date', value: bill.billDate.toISOString().slice(0, 10) },
          { label: 'Due date', value: bill.dueDate.toISOString().slice(0, 10) },
        ],
        sections: [{
          title: 'Bill totals',
          rows: [
            { label: 'Subtotal', value: money2(bill.subtotalAmount) },
            { label: 'Input VAT', value: money2(bill.vatAmount) },
            { label: 'Gross total', value: money2(bill.grossTotalAmount) },
            { label: 'Less: WHT withheld', value: `(${money2(bill.whtDeductedAmount)})` },
            { label: 'Net payable to vendor', value: money2(bill.netPayableToVendor), strong: true },
            { label: 'Amount paid', value: money2(bill.amountPaid) },
          ],
        }],
        table: {
          columns: [
            { key: 'line', header: '#', num: false }, { key: 'account', header: 'Account', num: false }, { key: 'desc', header: 'Description', num: false },
            { key: 'subtotal', header: 'Subtotal', num: true }, { key: 'vat', header: 'VAT', num: true }, { key: 'wht', header: 'WHT', num: true },
            { key: 'division', header: 'Division', num: false },
          ],
          rows: bill.lines.map((l, i) => ({
            line: String(i + 1), account: `${l.glAccount.accountCode} ${l.glAccount.name}`.slice(0, 34),
            desc: l.description.slice(0, 40),
            subtotal: money2(l.lineSubtotal), vat: money2(l.vatAmount), wht: money2(l.whtAmount),
            division: l.division.replaceAll('_', ' '),
          })),
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)', 'Received by (Vendor)'],
      };
    }

    case 'accounting-invoice': {
      const invoiceId = searchParams.get('invoiceId') ?? '';
      if (!invoiceId) {
        const aging = await (await import('@/services/accounting/financial-statements-engine')).getArAging(filters);
        return {
          docType: 'ACCOUNTING INVOICE',
          reference: `AR-AGING-${filters.endDate}`,
          date: filters.endDate,
          blurb: `Accounts receivable aging schedule as at ${filters.endDate}.`,
          meta: [{ label: 'As at', value: filters.endDate }, { label: 'Open invoices', value: String(aging.rows.length) }],
          sections: [{
            title: 'Aging totals',
            rows: [
              { label: 'Current', value: money2(aging.buckets.CURRENT) },
              { label: '1–30 days', value: money2(aging.buckets['1_30']) },
              { label: '31–60 days', value: money2(aging.buckets['31_60']) },
              { label: '61–90 days', value: money2(aging.buckets['61_90']) },
              { label: '90+ days', value: money2(aging.buckets.OVER_90) },
              { label: 'Total outstanding', value: money2(aging.total), strong: true },
            ],
          }],
          table: {
            columns: [
              { key: 'customer', header: 'Customer', num: false }, { key: 'ref', header: 'Invoice', num: false }, { key: 'due', header: 'Due', num: false },
              { key: 'days', header: 'Days overdue', num: true }, { key: 'outstanding', header: 'Outstanding', num: true }, { key: 'bucket', header: 'Bucket', num: false },
            ],
            rows: aging.rows.map((r) => ({
              customer: r.partyName.slice(0, 36), ref: r.documentRef, due: r.dueDate.toISOString().slice(0, 10),
              days: String(r.daysOverdue), outstanding: money2(r.outstanding), bucket: r.bucket.replaceAll('_', ' '),
            })),
          },
          signatures: ['Prepared by (Accountant)'],
        };
      }
      const inv = await db.accountingInvoice.findUnique({
        where: { id: invoiceId },
        include: { customer: { select: { buyerName: true, companyName: true } }, lines: { include: { glAccount: { select: { accountCode: true, name: true } } } } },
      });
      if (!inv) throw Object.assign(new Error('INVOICE_NOT_FOUND'), { code: 'P2025' });
      return {
        docType: 'ACCOUNTING INVOICE',
        reference: inv.invoiceRef,
        date: inv.invoiceDate.toISOString().slice(0, 10),
        blurb: `Accounting invoice — ${inv.customer.companyName ?? inv.customer.buyerName}.`,
        meta: [
          { label: 'Customer', value: inv.customer.companyName ?? inv.customer.buyerName },
          { label: 'Invoice date', value: inv.invoiceDate.toISOString().slice(0, 10) },
          { label: 'Due date', value: inv.dueDate.toISOString().slice(0, 10) },
          { label: 'Status', value: inv.status },
        ],
        sections: [{
          title: 'Invoice totals',
          rows: [
            { label: 'Subtotal', value: money2(inv.subtotalAmount) },
            { label: 'Output VAT', value: money2(inv.vatAmount) },
            { label: 'Gross total', value: money2(inv.grossTotalAmount) },
            { label: 'WHT receivable', value: money2(inv.whtReceivableAmount) },
            { label: 'Net receivable', value: money2(inv.netReceivableToCompany), strong: true },
            { label: 'Amount received', value: money2(inv.amountReceived) },
          ],
        }],
        table: {
          columns: [
            { key: 'line', header: '#', num: false }, { key: 'account', header: 'Account', num: false }, { key: 'desc', header: 'Description', num: false },
            { key: 'subtotal', header: 'Subtotal', num: true }, { key: 'vat', header: 'VAT', num: true }, { key: 'division', header: 'Division', num: false },
          ],
          rows: inv.lines.map((l, i) => ({
            line: String(i + 1), account: `${l.glAccount.accountCode} ${l.glAccount.name}`.slice(0, 34),
            desc: l.description.slice(0, 40), subtotal: money2(l.lineSubtotal), vat: money2(l.vatAmount),
            division: l.division.replaceAll('_', ' '),
          })),
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)'],
      };
    }

    case 'profit-loss': {
      const pl = await getProfitAndLoss(filters);
      const plRow = (x: { code: string; name: string; byDivision: Record<string, { toFixed(n: number): string }>; total: { toFixed(n: number): string } }) => ({
        label: `${x.code} ${x.name}`,
        AGRO_EXPORT: money2(x.byDivision.AGRO_EXPORT), POULTRY_FARM: money2(x.byDivision.POULTRY_FARM),
        CORPORATE_HQ: money2(x.byDivision.CORPORATE_HQ), total: money2(x.total),
      });
      return {
        docType: 'PROFIT & LOSS',
        reference: `PL-${filters.startDate}-${filters.endDate}`,
        date: filters.endDate,
        blurb: `Statement of profit or loss for ${dateLine}, by division and consolidated.`,
        meta: [
          { label: 'Period', value: dateLine },
          { label: 'Division', value: filters.division === 'ALL_CONSOLIDATED' ? 'All (consolidated)' : DIVISION_LABEL[filters.division] },
        ],
        proof: { label: `Net profit ${money2(pl.totals.netProfitTotal)}`, ok: true },
        sections: [{
          title: 'Result for the period',
          rows: [
            { label: 'Revenue', value: money2(pl.totals.revenueTotal) },
            { label: 'Cost of sales', value: money2(pl.totals.cogsTotal) },
            { label: 'Gross profit', value: money2(pl.totals.grossProfitTotal), strong: true },
            { label: 'Operating expenses', value: money2(pl.totals.expenseTotal) },
            { label: 'Net profit', value: money2(pl.totals.netProfitTotal), strong: true },
          ],
        }],
        table: {
          columns: [
            { key: 'label', header: 'Account', num: false },
            ...DIVISIONS.map((d) => ({ key: d, header: DIVISION_LABEL[d], num: true })),
            { key: 'total', header: 'Consolidated', num: true },
          ],
          rows: [
            ...[...pl.revenue, ...pl.otherIncome, ...pl.cogs, ...pl.expenses, ...pl.otherExpenses].map(plRow),
            {
              label: 'NET PROFIT',
              AGRO_EXPORT: money2(pl.totals.netProfitByDivision.AGRO_EXPORT),
              POULTRY_FARM: money2(pl.totals.netProfitByDivision.POULTRY_FARM),
              CORPORATE_HQ: money2(pl.totals.netProfitByDivision.CORPORATE_HQ),
              total: money2(pl.totals.netProfitTotal),
            },
          ],
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)'],
      };
    }

    case 'balance-sheet': {
      const bs = await getBalanceSheet(filters);
      return {
        docType: 'STATEMENT OF FINANCIAL POSITION',
        reference: `BS-${filters.endDate}`,
        date: filters.endDate,
        blurb: `Statement of financial position as at ${filters.endDate}. Contra-assets are shown as a deduction inside total assets.`,
        meta: [
          { label: 'As at', value: filters.endDate },
          { label: 'Division', value: filters.division === 'ALL_CONSOLIDATED' ? 'All (consolidated)' : DIVISION_LABEL[filters.division] },
        ],
        proof: {
          label: bs.balanced ? 'Assets = Liabilities + Equity' : `Difference ${money2(bs.totals.difference)}`,
          ok: bs.balanced,
        },
        sections: [
          {
            title: 'Balance sheet totals',
            rows: [
              { label: 'Total assets', value: money2(bs.totals.assetsTotal) },
              { label: 'Total liabilities', value: money2(bs.totals.liabilitiesTotal) },
              { label: 'Total equity (incl. current earnings)', value: money2(bs.totals.equityTotal.plus(bs.totals.currentPeriodEarnings)) },
              { label: 'Difference', value: money2(bs.totals.difference), strong: true },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'side', header: 'Section', num: false }, { key: 'code', header: 'Code', num: false },
            { key: 'name', header: 'Account', num: false }, { key: 'type', header: 'Type', num: false },
            { key: 'balance', header: 'Balance', num: true },
          ],
          rows: [
            ...bs.assets.map((r) => ({ side: 'Assets', code: r.code, name: r.name, type: r.type, balance: money2(r.balance) })),
            ...bs.liabilities.map((r) => ({ side: 'Liabilities', code: r.code, name: r.name, type: r.type, balance: money2(r.balance) })),
            ...bs.equity.map((r) => ({ side: 'Equity', code: r.code, name: r.name, type: r.type, balance: money2(r.balance) })),
            { side: 'Equity', code: '3120', name: 'Current period earnings (unclosed)', type: 'EQUITY', balance: money2(bs.totals.currentPeriodEarnings) },
          ],
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)'],
      };
    }

    case 'cash-flow': {
      const cf = await getIndirectCashFlow(filters);
      const lineRows = (section: string, lines: Array<{ label: string; amount: { toFixed(n: number): string } }>) =>
        lines.map((l) => ({ section, label: l.label, amount: money2(l.amount) }));
      return {
        docType: 'CASH FLOW STATEMENT',
        reference: `CF-${filters.startDate}-${filters.endDate}`,
        date: filters.endDate,
        blurb: `Indirect-method statement of cash flows for ${dateLine}.`,
        meta: [
          { label: 'Period', value: dateLine },
          { label: 'Division', value: filters.division === 'ALL_CONSOLIDATED' ? 'All (consolidated)' : DIVISION_LABEL[filters.division] },
        ],
        proof: {
          label: cf.identityHolds ? 'Opening + O + I + F + FX = Closing' : 'Identity does not hold',
          ok: cf.identityHolds,
        },
        sections: [
          {
            title: 'Cash movement',
            rows: [
              { label: 'Opening cash', value: money2(cf.openingCash) },
              { label: 'Operating activities', value: money2(cf.operating.total) },
              { label: 'Investing activities', value: money2(cf.investing.total) },
              { label: 'Financing activities', value: money2(cf.financing.total) },
              { label: 'FX effect', value: money2(cf.fxEffect) },
              { label: 'Closing cash', value: money2(cf.closingCash), strong: true },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'section', header: 'Activity', num: false }, { key: 'label', header: 'Line', num: false },
            { key: 'amount', header: 'Amount', num: true },
          ],
          rows: [
            ...lineRows('Operating', cf.operating.lines),
            ...lineRows('Investing', cf.investing.lines),
            ...lineRows('Financing', cf.financing.lines),
          ],
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)'],
      };
    }

    case 'ar-aging':
    case 'ap-aging': {
      const isAr = type === 'ar-aging';
      const aging = isAr ? await getArAging(filters) : await getApAging(filters);
      const partyLabel = isAr ? 'Customer' : 'Vendor';
      return {
        docType: isAr ? 'ACCOUNTS RECEIVABLE AGING' : 'ACCOUNTS PAYABLE AGING',
        reference: `${isAr ? 'AR' : 'AP'}-AGING-${filters.endDate}`,
        date: filters.endDate,
        blurb: `${isAr ? 'Accounts receivable' : 'Accounts payable'} aging schedule as at ${filters.endDate}.`,
        meta: [
          { label: 'As at', value: filters.endDate },
          { label: isAr ? 'Open invoices' : 'Open bills', value: String(aging.rows.length) },
        ],
        sections: [{
          title: 'Aging totals',
          rows: [
            { label: 'Current', value: money2(aging.buckets.CURRENT) },
            { label: '1–30 days', value: money2(aging.buckets['1_30']) },
            { label: '31–60 days', value: money2(aging.buckets['31_60']) },
            { label: '61–90 days', value: money2(aging.buckets['61_90']) },
            { label: '90+ days', value: money2(aging.buckets.OVER_90) },
            { label: 'Total outstanding', value: money2(aging.total), strong: true },
          ],
        }],
        table: {
          columns: [
            { key: 'party', header: partyLabel, num: false }, { key: 'ref', header: isAr ? 'Invoice' : 'Bill', num: false },
            { key: 'due', header: 'Due', num: false }, { key: 'days', header: 'Days overdue', num: true },
            { key: 'outstanding', header: 'Outstanding', num: true }, { key: 'bucket', header: 'Bucket', num: false },
          ],
          rows: aging.rows.map((r) => ({
            party: r.partyName.slice(0, 36), ref: r.documentRef, due: r.dueDate.toISOString().slice(0, 10),
            days: String(r.daysOverdue), outstanding: money2(r.outstanding), bucket: r.bucket.replaceAll('_', ' '),
          })),
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)'],
      };
    }

    case 'chart-of-accounts': {
      const accounts = await db.glAccount.findMany({
        where: { ...(filters.division !== 'ALL_CONSOLIDATED' ? { division: filters.division } : {}) },
        orderBy: { accountCode: 'asc' },
        select: { accountCode: true, name: true, accountType: true, normalBalance: true, isControlAccount: true, isActive: true, division: true },
      });
      return {
        docType: 'CHART OF ACCOUNTS',
        reference: `COA-${filters.division === 'ALL_CONSOLIDATED' ? 'ALL' : filters.division}-${todayIso()}`,
        date: todayIso(),
        blurb: 'The company-wide IFRS chart of accounts, one ledger for all three divisions.',
        meta: [
          { label: 'Division', value: filters.division === 'ALL_CONSOLIDATED' ? 'All (consolidated)' : DIVISION_LABEL[filters.division] },
          { label: 'Accounts', value: String(accounts.length) },
        ],
        table: {
          columns: [
            { key: 'code', header: 'Code', num: false }, { key: 'name', header: 'Account', num: false },
            { key: 'type', header: 'Type', num: false }, { key: 'normal', header: 'Normal bal.', num: false },
            { key: 'division', header: 'Division', num: false }, { key: 'control', header: 'Control', num: false },
            { key: 'active', header: 'Active', num: false },
          ],
          rows: accounts.map((a) => ({
            code: a.accountCode, name: a.name.slice(0, 44), type: a.accountType,
            normal: a.normalBalance, division: a.division.replaceAll('_', ' '),
            control: a.isControlAccount ? 'YES' : 'NO', active: a.isActive ? 'YES' : 'NO',
          })),
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)'],
      };
    }

    case 'tax-vat-wht-schedule': {
      const taxFilters = { startDate: filters.startDate, endDate: filters.endDate, division: filters.division };
      const [vat, wht] = await Promise.all([getVatReturnSummary(taxFilters), getWhtSchedule(taxFilters)]);
      return {
        docType: 'VAT & WHT SCHEDULE',
        reference: `TAX-${filters.startDate}-${filters.endDate}`,
        date: filters.endDate,
        blurb: `Nigerian VAT return summary and withholding-tax schedule for ${dateLine}.`,
        meta: [
          { label: 'Period', value: dateLine },
          { label: 'Division', value: filters.division === 'ALL_CONSOLIDATED' ? 'All (consolidated)' : DIVISION_LABEL[filters.division] },
        ],
        sections: [{
          title: 'VAT return summary',
          rows: [
            { label: 'Output VAT (sales)', value: money2(vat.outputVatTotal) },
            { label: 'Input VAT (purchases)', value: money2(vat.inputVatTotal) },
            { label: vat.payable ? 'Net VAT payable to FIRS' : 'Net VAT refundable / carry-forward', value: money2(vat.netVatPosition.abs()), strong: true },
            { label: 'WHT payable (withheld from vendors)', value: money2(wht.payableTotal) },
            { label: 'WHT receivable (suffered by company)', value: money2(wht.receivableTotal) },
          ],
        }],
        table: {
          columns: [
            { key: 'flow', header: 'Flow', num: false }, { key: 'party', header: 'Party', num: false }, { key: 'doc', header: 'Document', num: false },
            { key: 'base', header: 'Base', num: true }, { key: 'tax', header: 'Tax', num: true },
          ],
          rows: [
            ...vat.outputVat.map((l) => ({ flow: 'VAT_OUTPUT', party: l.taxName.slice(0, 24), doc: l.taxCode, base: money2(l.taxableBase), tax: money2(l.taxAmount) })),
            ...vat.inputVat.map((l) => ({ flow: 'VAT_INPUT', party: l.taxName.slice(0, 24), doc: l.taxCode, base: money2(l.taxableBase), tax: money2(l.taxAmount) })),
            ...wht.payableRows.map((r) => ({ flow: 'WHT_PAYABLE', party: r.partyName.slice(0, 24), doc: r.documentRef, base: money2(r.taxableBase), tax: money2(r.whtAmount) })),
            ...wht.receivableRows.map((r) => ({ flow: 'WHT_RECEIVABLE', party: r.partyName.slice(0, 24), doc: r.documentRef, base: money2(r.taxableBase), tax: money2(r.whtAmount) })),
          ],
        },
        signatures: ['Prepared by (Accountant)', 'Approved by (CFO / Director)'],
      };
    }
  }
}
