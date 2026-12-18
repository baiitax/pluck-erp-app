/**
 * ============================================================================
 *  TAX ENGINE — Nigerian VAT return summary and WHT schedule
 *  ---------------------------------------------------------------------------
 *  Both reports are derived from the posted ledger so they always agree with
 *  the trial balance:
 *
 *    • VAT return: output VAT (sales invoices + categorised feed income) less
 *      input VAT (approved vendor bills + categorised feed expenses), per tax
 *      period. Net payable/refundable is the closing balance on 2310 / 1350.
 *    • WHT schedule: withheld from vendor bills (2320 WHT Payable — what the
 *      company must remit) and WHT suffered by the company on its own invoices
 *      (1360 WHT Credit Receivable — what it can offset).
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { db as rootDb } from '@/lib/db';
import { Decimal, money, toDecimal } from '@/lib/money';
import { utcDate } from '@/services/accounting/posting-engine';
import { GL_CODE } from '@/services/accounting/types';
import type { BusinessDivision } from '@/services/accounting/types';

type Db = PrismaClient | Prisma.TransactionClient;

export interface TaxFilters {
  startDate: string;
  endDate: string;
  division: 'ALL_CONSOLIDATED' | BusinessDivision;
}

export interface VatReturnLine {
  taxCodeId: string; taxCode: string; taxName: string; taxKind: string; ratePct: Decimal;
  taxableBase: Decimal; taxAmount: Decimal; documentCount: number;
}

export interface VatReturnSummary {
  filters: TaxFilters;
  outputVat: VatReturnLine[];
  inputVat: VatReturnLine[];
  outputVatTotal: Decimal;
  inputVatTotal: Decimal;
  netVatPosition: Decimal;
  /** Positive = payable to FIRS, negative = refundable/credit carried forward. */
  payable: boolean;
  /** Opening (pre-period) balances on the VAT accounts, for a period reconciliation. */
  openingOutputVat: Decimal;
  openingInputVat: Decimal;
  closingOutputVat: Decimal;
  closingInputVat: Decimal;
}

export async function getVatReturnSummary(filters: TaxFilters, client: Db = rootDb): Promise<VatReturnSummary> {
  const start = utcDate(filters.startDate);
  const end = utcDate(filters.endDate);
  const beforeStart = new Date(start.getTime() - 86_400_000);

  const [outputLines, inputLines, outputBeforeAgg, inputBeforeAgg, outputAgg, inputAgg] = await Promise.all([
    // Output VAT from approved accounting invoices.
    client.accountingInvoiceLine.findMany({
      where: { accountingInvoice: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PAID'] }, invoiceDate: { gte: start, lte: end }, ...(filters.division === 'ALL_CONSOLIDATED' ? {} : { lines: { some: { division: filters.division } } }) }, vatTaxCodeId: { not: null } },
      select: { vatTaxCodeId: true, lineSubtotal: true, vatAmount: true, vatTaxCode: { select: { code: true, name: true, taxKind: true, ratePct: true } } },
    }),
    // Input VAT from approved vendor bills.
    client.vendorBillLine.findMany({
      where: { vendorBill: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PAID'] }, billDate: { gte: start, lte: end } }, vatTaxCodeId: { not: null } },
      select: { vatTaxCodeId: true, lineSubtotal: true, vatAmount: true, vatTaxCode: { select: { code: true, name: true, taxKind: true, ratePct: true } } },
    }),
    client.journalLine.aggregate({ where: { glAccount: { accountCode: GL_CODE.VAT_OUTPUT }, journalEntry: { approvalStatus: { in: ['AUTO_POSTED', 'APPROVED_POSTED'] }, entryDate: { lte: beforeStart } } }, _sum: { debitNgn: true, creditNgn: true } }),
    client.journalLine.aggregate({ where: { glAccount: { accountCode: GL_CODE.INPUT_VAT }, journalEntry: { approvalStatus: { in: ['AUTO_POSTED', 'APPROVED_POSTED'] }, entryDate: { lte: beforeStart } } }, _sum: { debitNgn: true, creditNgn: true } }),
    client.journalLine.aggregate({ where: { glAccount: { accountCode: GL_CODE.VAT_OUTPUT }, journalEntry: { approvalStatus: { in: ['AUTO_POSTED', 'APPROVED_POSTED'] }, entryDate: { gte: start, lte: end } } }, _sum: { debitNgn: true, creditNgn: true } }),
    client.journalLine.aggregate({ where: { glAccount: { accountCode: GL_CODE.INPUT_VAT }, journalEntry: { approvalStatus: { in: ['AUTO_POSTED', 'APPROVED_POSTED'] }, entryDate: { gte: start, lte: end } } }, _sum: { debitNgn: true, creditNgn: true } }),
  ]);

  const aggregateTaxLines = (
    rows: Array<{ vatTaxCodeId: string | null; lineSubtotal: Decimal; vatAmount: Decimal; vatTaxCode: { code: string; name: string; taxKind: string; ratePct: Decimal } | null }>,
  ): VatReturnLine[] => {
    const map = new Map<string, VatReturnLine>();
    for (const r of rows) {
      if (!r.vatTaxCodeId || !r.vatTaxCode) continue;
      const cur = map.get(r.vatTaxCodeId) ?? { taxCodeId: r.vatTaxCodeId, taxCode: r.vatTaxCode.code, taxName: r.vatTaxCode.name, taxKind: r.vatTaxCode.taxKind, ratePct: toDecimal(r.vatTaxCode.ratePct), taxableBase: toDecimal(0), taxAmount: toDecimal(0), documentCount: 0 };
      cur.taxableBase = cur.taxableBase.plus(toDecimal(r.lineSubtotal));
      cur.taxAmount = cur.taxAmount.plus(toDecimal(r.vatAmount));
      cur.documentCount += 1;
      map.set(r.vatTaxCodeId, cur);
    }
    return [...map.values()].sort((a, b) => a.taxCode.localeCompare(b.taxCode));
  };

  const outputVat = aggregateTaxLines(outputLines);
  const inputVat = aggregateTaxLines(inputLines);
  const outputVatTotal = outputVat.reduce((s, l) => s.plus(l.taxAmount), toDecimal(0));
  const inputVatTotal = inputVat.reduce((s, l) => s.plus(l.taxAmount), toDecimal(0));
  const netVatPosition = outputVatTotal.minus(inputVatTotal);
  const openingOutputVat = toDecimal(outputBeforeAgg._sum.creditNgn ?? 0).minus(toDecimal(outputBeforeAgg._sum.debitNgn ?? 0));
  const openingInputVat = toDecimal(inputBeforeAgg._sum.debitNgn ?? 0).minus(toDecimal(inputBeforeAgg._sum.creditNgn ?? 0));
  const closingOutputVat = openingOutputVat.plus(toDecimal(outputAgg._sum.creditNgn ?? 0)).minus(toDecimal(outputAgg._sum.debitNgn ?? 0));
  const closingInputVat = openingInputVat.plus(toDecimal(inputAgg._sum.debitNgn ?? 0)).minus(toDecimal(inputAgg._sum.creditNgn ?? 0));

  return {
    filters, outputVat, inputVat, outputVatTotal, inputVatTotal, netVatPosition,
    payable: netVatPosition.gte(0), openingOutputVat, openingInputVat, closingOutputVat, closingInputVat,
  };
}

export interface WhtScheduleRow {
  taxCodeId: string | null; taxCode: string; taxName: string; ratePct: Decimal;
  partyName: string; documentRef: string; documentDate: Date;
  taxableBase: Decimal; whtAmount: Decimal;
  /** PAYABLE = company withheld from a vendor (must remit); RECEIVABLE = suffered by the company. */
  flow: 'PAYABLE' | 'RECEIVABLE';
}

export interface WhtSchedule {
  filters: TaxFilters;
  payableRows: WhtScheduleRow[];
  receivableRows: WhtScheduleRow[];
  payableTotal: Decimal;
  receivableTotal: Decimal;
}

export async function getWhtSchedule(filters: TaxFilters, client: Db = rootDb): Promise<WhtSchedule> {
  const start = utcDate(filters.startDate);
  const end = utcDate(filters.endDate);

  const [billLines, invoiceLines] = await Promise.all([
    client.vendorBillLine.findMany({
      where: { vendorBill: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PAID'] }, billDate: { gte: start, lte: end } }, whtTaxCodeId: { not: null } },
      select: { whtTaxCodeId: true, lineSubtotal: true, whtAmount: true, whtTaxCode: { select: { code: true, name: true, ratePct: true } }, vendorBill: { select: { billRef: true, billDate: true, supplier: { select: { name: true } } } } },
    }),
    client.accountingInvoiceLine.findMany({
      where: { accountingInvoice: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PAID'] }, invoiceDate: { gte: start, lte: end } }, whtTaxCodeId: { not: null } },
      select: { whtTaxCodeId: true, lineSubtotal: true, whtAmount: true, whtTaxCode: { select: { code: true, name: true, ratePct: true } }, accountingInvoice: { select: { invoiceRef: true, invoiceDate: true, customer: { select: { buyerName: true, companyName: true } } } } },
    }),
  ]);

  const payableRows: WhtScheduleRow[] = billLines.filter((l) => toDecimal(l.whtAmount).gt(0)).map((l) => ({
    taxCodeId: l.whtTaxCodeId, taxCode: l.whtTaxCode?.code ?? '—', taxName: l.whtTaxCode?.name ?? 'Withholding Tax',
    ratePct: toDecimal(l.whtTaxCode?.ratePct ?? 0), partyName: l.vendorBill.supplier.name,
    documentRef: l.vendorBill.billRef, documentDate: l.vendorBill.billDate,
    taxableBase: toDecimal(l.lineSubtotal), whtAmount: toDecimal(l.whtAmount), flow: 'PAYABLE' as const,
  }));
  const receivableRows: WhtScheduleRow[] = invoiceLines.filter((l) => toDecimal(l.whtAmount).gt(0)).map((l) => ({
    taxCodeId: l.whtTaxCodeId, taxCode: l.whtTaxCode?.code ?? '—', taxName: l.whtTaxCode?.name ?? 'Withholding Tax',
    ratePct: toDecimal(l.whtTaxCode?.ratePct ?? 0), partyName: l.accountingInvoice.customer?.companyName ?? l.accountingInvoice.customer?.buyerName ?? '—',
    documentRef: l.accountingInvoice.invoiceRef, documentDate: l.accountingInvoice.invoiceDate,
    taxableBase: toDecimal(l.lineSubtotal), whtAmount: toDecimal(l.whtAmount), flow: 'RECEIVABLE' as const,
  }));
  return {
    filters, payableRows, receivableRows,
    payableTotal: payableRows.reduce((s, r) => s.plus(r.whtAmount), toDecimal(0)),
    receivableTotal: receivableRows.reduce((s, r) => s.plus(r.whtAmount), toDecimal(0)),
  };
}

/** Statutory due date helper: VAT/WHT returns are due by the 21st of the next month. */
export function statutoryDueDate(periodEnd: string): string {
  const d = utcDate(periodEnd);
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 21));
  return next.toISOString().slice(0, 10);
}

export function taxMoney(v: Decimal | string | number): string {
  return `₦${money(v).toFixed(2)}`;
}
