import Link from 'next/link';
import type { ReactNode } from 'react';
import { kgFormat, moneyNGN, moneyUSD } from '@/lib/money';
import { hasIncompleteBankEvidence, maskAccountNumber } from '@/lib/executive-accounting';
import type { ControlCenterData } from '@/lib/queries/control-center';

const panel = 'min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm print:break-inside-auto print:rounded-none print:border-slate-400 print:shadow-none';
const amount = (value: string) => moneyNGN(value, { code: false });
type Column = { label: string; numeric?: boolean };
type Row = { key: string; cells: ReactNode[] };

/** Accessible desktop table and phone cards; both represent the same data. */
function Schedule({ title, description, columns, rows, empty, href, footer }: { title: string; description: string; columns: Column[]; rows: Row[]; empty: string; href: string; footer?: ReactNode[] }) {
  return <section className={panel} aria-label={title}>
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 print:border-slate-300"><div><h2 className="text-base font-bold text-slate-950">{title}</h2><p className="mt-1 max-w-3xl text-xs leading-5 text-slate-600">{description}</p></div><Link href={href} className="inline-flex min-h-10 items-center text-xs font-bold text-emerald-800 print:hidden">Open register →</Link></header>
    {rows.length === 0 ? <p className="px-5 py-6 text-sm text-slate-600">{empty}</p> : <>
      <div className="space-y-3 p-4 md:hidden print:hidden">{rows.map(row => <dl key={row.key} className="space-y-2 rounded-xl border border-slate-200 p-3">{row.cells.map((cell, i) => <div key={columns[i]?.label ?? i} className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs"><dt className="text-slate-600">{columns[i]?.label}</dt><dd className="min-w-0 break-words text-right font-semibold tabular-nums text-slate-900">{cell}</dd></div>)}</dl>)}{footer && <dl className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">{footer.map((cell, i) => <div key={columns[i]?.label ?? i} className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs"><dt className="font-bold text-slate-700">{columns[i]?.label}</dt><dd className="min-w-0 break-words text-right font-bold tabular-nums text-slate-900">{cell}</dd></div>)}</dl>}</div>
      <div className="hidden overflow-x-auto md:block print:block print:overflow-visible"><table className="w-full text-left text-xs tabular-nums"><thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-600 print:bg-white"><tr>{columns.map(col => <th key={col.label} scope="col" className={`px-4 py-3 font-bold ${col.numeric ? 'text-right' : ''}`}>{col.label}</th>)}</tr></thead><tbody className="divide-y divide-slate-100 print:divide-slate-300">{rows.map(row => <tr key={row.key} className="print:break-inside-avoid">{row.cells.map((cell, i) => <td key={columns[i]?.label ?? i} className={`px-4 py-3 align-top text-slate-800 ${columns[i]?.numeric ? 'text-right font-semibold' : ''}`}>{cell}</td>)}</tr>)}</tbody>{footer && <tfoot className="border-t border-slate-200 bg-slate-50 print:bg-white"><tr>{footer.map((cell, i) => <td key={columns[i]?.label ?? i} className={`px-4 py-3 font-bold text-slate-900 ${columns[i]?.numeric ? 'text-right tabular-nums' : ''}`}>{cell}</td>)}</tr></tfoot>}</table></div>
    </>}
  </section>;
}

export default function ExecutiveAccountingSchedules({ data }: { data: ControlCenterData }) {
  const cashIncomplete = hasIncompleteBankEvidence(data.banks, data.period.reportingDate);
  const assetRows: Row[] = [
    { key: 'fixed', cells: ['Fixed assets', 'Net book value from fixed-asset register', amount(data.balanceSheet.fixedAssetsNgn)] },
    { key: 'inventory', cells: ['Inventories', 'Raw, clean and waste carrying values', amount(data.balanceSheet.totalInventoriesNgn)] },
    { key: 'advances', cells: ['Supplier advances', 'Prepaid supplier credit', amount(data.balanceSheet.supplierCreditNgn)] },
    { key: 'cash', cells: ['Cash and bank balances', 'Bank balances translated using closing FX', cashIncomplete ? 'Unavailable' : amount(data.balanceSheet.cashNgn)] },
    { key: 'receivables', cells: ['Trade receivables', 'Outstanding customer positions', amount(data.balanceSheet.tradeReceivablesNgn)] },
    { key: 'investments', cells: ['Investments', 'Investment carrying values', amount(data.balanceSheet.investmentsNgn)] },
  ];
  const bankRows: Row[] = data.banks.map((b, i) => {
    const eligible = !!b.weekEnding && b.weekEnding <= data.period.reportingDate;
    return { key: `${b.bankName}-${b.accountNumber}-${i}`, cells: [b.bankName, maskAccountNumber(b.accountNumber), b.currency, b.weekEnding ?? 'Unavailable', eligible ? (b.currency === 'USD' ? moneyUSD(b.closingBalance) : moneyNGN(b.closingBalance)) : 'Unavailable', eligible ? amount(b.closingNgn) : 'Unavailable'] };
  });
  const payableAsOf = data.period.reportingDate;
  const payableToday = data.period.today;
  const payableRows: Row[] = data.payables.map((p, i) => {
    const clearedAfter = Number(p.outstandingTodayNgn) === 0 && Number(p.settledAfterReportingNgn) > 0;
    return {
      key: `${p.kind}-${p.ref}-${i}`,
      cells: [
        p.creditor,
        p.ref,
        p.dueDate ?? 'Not recorded',
        amount(p.outstandingNgn),
        Number(p.settledAfterReportingNgn) > 0 ? amount(p.settledAfterReportingNgn) : '—',
        <span key="today" className={Number(p.outstandingTodayNgn) === 0 ? 'text-slate-500' : 'font-bold'}>{amount(p.outstandingTodayNgn)}</span>,
        clearedAfter
          ? `Paid after ${payableAsOf}`
          : p.overdue
            ? 'Overdue'
            : p.dueDate
              ? 'Not overdue'
              : 'Due date unavailable',
      ],
    };
  });
  const payableFooter: ReactNode[] = data.payables.length === 0 ? [] : [
    `Total · ${data.payables.length} obligor${data.payables.length === 1 ? '' : 's'}`,
    '',
    '',
    amount(data.payableTotals.corporateNgn),
    amount(data.payableTotals.settledAfterReportingNgn),
    amount(data.payableTotals.corporateTodayNgn),
    Number(data.payableTotals.overdueTodayNgn) > 0 ? `${amount(data.payableTotals.overdueTodayNgn)} overdue today` : 'None overdue today',
  ];
  const inventoryRows: Row[] = data.ledger.flatMap(product => product.stages.map(stage => ({ key: stage.key, cells: [product.productName, stage.stage, kgFormat(stage.openingKg), kgFormat(stage.inflowKg), kgFormat(stage.outflowKg), kgFormat(stage.closingKg), amount(stage.carryingValueNgn)] })));
  const supplierRows: Row[] = data.suppliers.map((s, i) => ({ key: `${s.legacyCode}-${i}`, cells: [s.name, s.legacyCode, amount(s.cashFundedNgn), amount(s.stockDeliveredNgn), amount(s.refundsNgn), amount(s.netAdvanceNgn), amount(s.tradeCreditorNgn)] }));
  return <div className="space-y-5">
    <section className={`${panel} p-5`} aria-label="Company book valuation"><div className="grid gap-5 lg:grid-cols-[1fr_1.2fr]"><div><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-700">Accounting basis</p><h2 className="mt-1 text-xl font-bold text-slate-950">Company net assets</h2><p className="mt-2 text-sm leading-6 text-slate-600">The recorded asset-backed book value is assets less liabilities included by the current valuation engine. This is not a market valuation, enterprise value in the conventional finance sense, or an independent IFRS opinion.</p><p className="mt-5 text-xs font-semibold uppercase tracking-wide text-slate-500">Indicative net assets · NGN</p><p className="mt-1 break-words text-2xl font-bold tabular-nums text-slate-950">{cashIncomplete ? 'Unavailable' : amount(data.valuation.enterpriseValueNgn)}</p><p className="mt-2 text-xs text-slate-600">{cashIncomplete ? 'Withheld because bank evidence is incomplete or outside the reporting date.' : `Engine bridge ${data.valuation.ties ? 'ties' : 'has a variance'} · residual ${amount(data.valuation.residualNgn)}.`}</p></div>
      <dl className="rounded-xl bg-slate-50 p-4 text-sm print:border print:border-slate-300 print:bg-white"><div className="flex flex-wrap justify-between gap-2 border-b border-slate-200 py-2"><dt>Total recorded assets</dt><dd className="font-bold tabular-nums">{cashIncomplete ? 'Unavailable' : amount(data.valuation.totalAssetsNgn)}</dd></div><div className="flex flex-wrap justify-between gap-2 border-b border-slate-200 py-2"><dt>Less recorded liabilities</dt><dd className="font-bold tabular-nums">{amount(data.valuation.totalLiabilitiesNgn)}</dd></div><div className="flex flex-wrap justify-between gap-2 py-2"><dt className="font-bold">Net assets</dt><dd className="font-bold tabular-nums">{cashIncomplete ? 'Unavailable' : amount(data.valuation.enterpriseValueNgn)}</dd></div><p className="mt-2 text-xs leading-5 text-slate-600">Liabilities shown include corporate payables and trade creditors available to this engine; other obligations may be absent. The accounting identity does not establish completeness or fair value.</p></dl>
    </div></section>
    <Schedule title="Asset schedule" description="Classes used by the valuation engine; cash-dependent totals are withheld when bank evidence is incomplete. For item-level fixed assets, open the asset register." columns={[{ label: 'Asset class' }, { label: 'Basis / source' }, { label: 'Carrying value', numeric: true }]} rows={assetRows} empty="No asset classes available." href="/treasury/fixed-assets" />
    <Schedule title="Payables schedule" description={`Corporate obligations still carrying a balance. The period-end column is struck at the reporting date (${payableAsOf}); the last two columns read the settlement record as it stands today (${payableToday}), so an obligation paid after the reporting date shows what was still open then and what is actually owed now. Settled, written-off and cancelled payables are excluded; unfunded supplier deliveries are trade creditors and appear on the supplier-credit schedule instead. Amounts are not independently reconciled.`} columns={[{ label: 'Creditor' }, { label: 'Reference' }, { label: 'Due date' }, { label: `Outstanding at ${payableAsOf}`, numeric: true }, { label: 'Settled since', numeric: true }, { label: 'Outstanding today', numeric: true }, { label: 'Status' }]} rows={payableRows} footer={payableFooter.length > 0 ? payableFooter : undefined} empty="No payable positions returned for this selection." href="/finance/payables" />
    <Schedule title="Inventory schedule" description="Product and stage movements from the inventory and costing engines. Closing carrying values are engine outputs, not independently verified lower-of-cost-and-NRV assessments." columns={[{ label: 'Product' }, { label: 'Stage' }, { label: 'Opening', numeric: true }, { label: 'Inflow', numeric: true }, { label: 'Outflow', numeric: true }, { label: 'Closing', numeric: true }, { label: 'Carrying NGN', numeric: true }]} rows={inventoryRows} empty="No product ledger rows returned for this selection." href="/dashboard/stock" />
    <Schedule title="Bank balance schedule" description={`Latest returned account snapshots; USD is translated at ${data.fx.closing} NGN/USD effective ${data.fx.closingDate}. Snapshots after the reporting date or missing dates are withheld. Account identifiers are masked.`} columns={[{ label: 'Bank' }, { label: 'Account' }, { label: 'Currency' }, { label: 'Snapshot date' }, { label: 'Original balance', numeric: true }, { label: 'NGN equivalent', numeric: true }]} rows={bankRows} empty="No active bank account snapshots returned. Bank-dependent totals remain unavailable." href="/treasury/banks" />
    <Schedule title="Supplier credits & advances" description="Every supplier still holding a position: prepaid advances are assets, deliveries in excess of the cash advanced are trade creditors. Unfunded suppliers that delivered on credit appear here too, so the trade-creditor column sums to the balance-sheet line. These positions use the selected period end, which may differ from the reporting date." columns={[{ label: 'Supplier' }, { label: 'Reference' }, { label: 'Funded NGN', numeric: true }, { label: 'Delivered NGN', numeric: true }, { label: 'Refunded NGN', numeric: true }, { label: 'Prepaid NGN', numeric: true }, { label: 'Trade creditor NGN', numeric: true }]} rows={supplierRows} empty="No supplier positions returned for this selection." href="/procurement/supplier-advances" />
  </div>;
}
