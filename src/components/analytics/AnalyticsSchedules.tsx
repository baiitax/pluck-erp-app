// Server component — every table on the two analytical dashboards lives here,
// never in page.tsx (the responsive-tables test scans page.tsx for
// `overflow-x-auto` and requires `print:overflow-visible` on it).

import Link from 'next/link';
import { BsCheck2Circle, BsDashCircle, BsExclamationTriangle } from 'react-icons/bs';

import type {
  AgingBucketRow,
  CashFlowStatement,
  ComparativeIncomeStatement,
  ControlTieOut,
  InventoryAuditRow,
  PoultryMatrix,
} from '@/services/analytics/types';

const ngn = (v: string | null) => {
  if (v === null) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n < 0 ? '−' : ''}₦${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
};
const pctStr = (v: string | null) => (v === null ? '—' : `${v}%`);

function TieMark({ ties }: { ties: boolean }) {
  return ties
    ? <BsCheck2Circle className="inline text-cfo-green" title="Ties" aria-label="Ties" />
    : <BsExclamationTriangle className="inline text-cfo-orange" title="Variance" aria-label="Variance" />;
}

// ---------------------------------------------------------------------------
//  Comparative / common-size income statement
// ---------------------------------------------------------------------------

export function ComparativeStatementTable({ statement }: { statement: ComparativeIncomeStatement }) {
  const cols = statement.columns;
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="cfo-table w-full min-w-[880px] text-[11.5px]">
        <thead>
          <tr>
            <th className="sticky left-0 bg-white text-left">Line</th>
            {cols.map((c) => (
              <th key={c.key} className="text-right">
                {c.label}
                <span className="ml-1 text-[9.5px] font-medium text-cfo-muted">{c.division === 'GROUP' ? 'Group' : c.division === 'AGRO_EXPORT' ? 'Export' : 'Farm'}</span>
              </th>
            ))}
            <th className="text-right">Common size</th>
            <th className="text-right">vs Prior</th>
          </tr>
        </thead>
        <tbody>
          {statement.rows.map((r) => {
            const emphasise = r.emphasise || r.kind === 'SUBTOTAL' || r.kind === 'NET' || r.kind === 'OPERATING';
            const variance = r.variancePrior[0] ?? null;
            const vNum = variance === null ? null : Number(variance);
            return (
              <tr key={r.key} className={emphasise ? 'bg-cfo-surface-2/50 font-bold' : ''}>
                <td className={`sticky left-0 bg-white text-left ${emphasise ? 'font-bold text-cfo-ink' : 'text-cfo-ink'}`}>{r.label}</td>
                {r.amounts.map((a, i) => (
                  <td key={i} className="num text-right">{ngn(a)}</td>
                ))}
                <td className="num text-right text-cfo-muted">{pctStr(r.commonSizePct[0] ?? null)}</td>
                <td className={`num text-right ${vNum === null ? 'text-cfo-muted' : vNum >= 0 ? 'text-cfo-green' : 'text-cfo-red'}`}>{ngn(variance)}</td>
              </tr>
            );
          })}
          <tr className="border-t-2 border-cfo-ink/20 font-bold">
            <td className="sticky left-0 bg-white text-left">Net margin</td>
            <td className="num text-right" colSpan={Math.max(1, cols.length)}>{pctStr(statement.totals.netMarginPct)}</td>
            <td className="num text-right">{pctStr(statement.totals.grossMarginPct)}</td>
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
//  AP / AR aging bucket matrix
// ---------------------------------------------------------------------------

export function AgingMatrixTable({ rows }: { rows: AgingBucketRow[] }) {
  const total = rows.reduce((a, r) => a + Number(r.netNgn), 0);
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="cfo-table w-full min-w-[560px] text-[11.5px]">
        <thead>
          <tr>
            <th className="text-left">Bucket</th>
            <th className="text-right">Receivables</th>
            <th className="text-right">Payables</th>
            <th className="text-right">Net exposure</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.bucket}>
              <td>
                <span className="font-semibold text-cfo-ink">{r.label}</span>
                <span className="ml-1.5 text-[10px] text-cfo-muted">{r.receivableCount} AR · {r.payableCount} AP</span>
              </td>
              <td className="num text-right">{ngn(r.receivablesNgn)}</td>
              <td className="num text-right">{ngn(r.payablesNgn)}</td>
              <td className="num text-right font-semibold">{ngn(r.netNgn)}</td>
            </tr>
          ))}
          <tr className="border-t border-cfo-line-2 font-bold">
            <td>Total</td>
            <td className="num text-right" colSpan={2}>{ngn(rows.reduce((a, r) => a + Number(r.receivablesNgn), 0).toString())} / {ngn(rows.reduce((a, r) => a + Number(r.payablesNgn), 0).toString())}</td>
            <td className={`num text-right ${total >= 0 ? 'text-cfo-ink' : 'text-cfo-red'}`}>{ngn(total.toString())}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
//  IAS 7 indirect cash-flow statement
// ---------------------------------------------------------------------------

export function CashFlowTable({ cf }: { cf: CashFlowStatement }) {
  const section = (title: string, rows: Array<{ label: string; amountNgn: string; note: string }>, net: string) => (
    <tbody key={title}>
      <tr className="bg-cfo-surface-2/60">
        <td className="sticky left-0 bg-cfo-surface-2/60 font-bold text-cfo-ink" colSpan={2}>{title}</td>
      </tr>
      {rows.length === 0 ? (
        <tr><td className="text-cfo-muted" colSpan={2}>No movements in this class for the period.</td></tr>
      ) : rows.map((r, i) => (
        <tr key={`${title}-${i}`}>
          <td className="text-cfo-ink">{r.label}<span className="ml-1.5 text-[10px] text-cfo-muted">{r.note}</span></td>
          <td className="num text-right">{ngn(r.amountNgn)}</td>
        </tr>
      ))}
      <tr className="font-bold">
        <td>Net {title.toLowerCase()}</td>
        <td className="num text-right">{ngn(net)}</td>
      </tr>
    </tbody>
  );
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="cfo-table w-full min-w-[620px] text-[11.5px]">
        <thead>
          <tr><th className="text-left">Line</th><th className="text-right">Amount (NGN)</th></tr>
        </thead>
        {section('Operating activities', cf.operating, cf.netOperatingNgn)}
        {section('Investing activities', cf.investing, cf.netInvestingNgn)}
        {section('Financing activities', cf.financing, cf.netFinancingNgn)}
        <tbody>
          <tr className="border-t border-cfo-line-2 font-bold">
            <td>Net movement in cash</td>
            <td className="num text-right">{ngn(cf.netMovementNgn)}</td>
          </tr>
          <tr>
            <td>Opening cash</td>
            <td className="num text-right">{ngn(cf.openingCashNgn)}</td>
          </tr>
          <tr>
            <td>Computed closing cash <TieMark ties={cf.ties} /></td>
            <td className="num text-right">{ngn(cf.computedClosingNgn)}</td>
          </tr>
          <tr>
            <td>Balance-sheet closing cash</td>
            <td className="num text-right">{ngn(cf.closingCashNgn)}</td>
          </tr>
          <tr className={cf.ties ? '' : 'text-cfo-red'}>
            <td>Residual</td>
            <td className="num text-right font-bold">{ngn(cf.residualNgn)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Inventory roll-forward audit
// ---------------------------------------------------------------------------

export function InventoryAuditTable({ rows }: { rows: InventoryAuditRow[] }) {
  if (rows.length === 0) return <p className="text-[12px] text-cfo-muted">No inventory roll-forward rows for the period.</p>;
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="cfo-table w-full min-w-[760px] text-[11.5px]">
        <thead>
          <tr>
            <th className="text-left">Product</th>
            <th className="text-left">Stage</th>
            <th className="text-right">Opening kg</th>
            <th className="text-right">In kg</th>
            <th className="text-right">Out kg</th>
            <th className="text-right">Adj kg</th>
            <th className="text-right">Closing kg</th>
            <th className="text-right">Residual</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.productCode}-${r.stage}-${i}`}>
              <td><span className="num font-semibold text-cfo-ink">{r.productCode}</span> <span className="text-cfo-muted">{r.productName}</span></td>
              <td><span className="rounded bg-cfo-surface-2 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.06em]">{r.stage}</span></td>
              <td className="num text-right">{Number(r.openingKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })}</td>
              <td className="num text-right">{Number(r.inKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })}</td>
              <td className="num text-right">{Number(r.outKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })}</td>
              <td className="num text-right">{Number(r.adjustmentKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })}</td>
              <td className="num text-right font-semibold">{Number(r.closingKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })}</td>
              <td className={`num text-right ${r.ties ? 'text-cfo-green' : 'text-cfo-orange'}`}>
                {Number(r.residualKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })} <TieMark ties={r.ties} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Control-account tie-out points
// ---------------------------------------------------------------------------

export function TieOutTable({ tieOut }: { tieOut: ControlTieOut }) {
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="cfo-table w-full min-w-[820px] text-[11.5px]">
        <thead>
          <tr>
            <th className="text-left">Control account</th>
            <th className="text-left">GL codes</th>
            <th className="text-right">GL balance</th>
            <th className="text-right">Sub-ledger</th>
            <th className="text-right">Variance</th>
            <th className="text-right">Tolerance</th>
          </tr>
        </thead>
        <tbody>
          {tieOut.points.map((p) => (
            <tr key={p.key}>
              <td>
                <Link href={p.href} className="font-semibold text-cfo-ink underline decoration-cfo-line-2 underline-offset-2 hover:text-cfo-green">{p.label}</Link>
                <span className="block text-[10px] leading-4 text-cfo-muted">{p.note}</span>
              </td>
              <td className="num text-[10.5px] text-cfo-muted">{p.glCodes.join(', ')}</td>
              <td className="num text-right">{ngn(p.glBalanceNgn)}</td>
              <td className="num text-right">{ngn(p.subLedgerNgn)}</td>
              <td className={`num text-right font-semibold ${p.ties ? 'text-cfo-green' : 'text-cfo-red'}`}>{ngn(p.varianceNgn)}</td>
              <td className="num text-right text-cfo-muted">{ngn(p.toleranceNgn)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Poultry site matrix
// ---------------------------------------------------------------------------

export function PoultryMatrixTable({ matrix }: { matrix: PoultryMatrix }) {
  if (matrix.unavailable) return <p className="text-[12px] text-cfo-muted">The poultry tables could not be read for the period. No figures are shown rather than a partial matrix.</p>;
  if (matrix.sites.length === 0) return <p className="text-[12px] text-cfo-muted">No active farm site has activity in this period.</p>;
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="cfo-table w-full min-w-[1020px] text-[11.5px]">
        <thead>
          <tr>
            <th className="sticky left-0 bg-white text-left">Site</th>
            <th className="text-right">Live birds</th>
            <th className="text-right">Hen-day %</th>
            <th className="text-right">Crates sold</th>
            <th className="text-right">Crate revenue</th>
            <th className="text-right">Crate cost</th>
            <th className="text-right">Crate margin</th>
            <th className="text-right">FCR</th>
            <th className="text-right">Mortality</th>
            <th className="text-right">Dressing yield</th>
            <th className="text-right">Feed runway (days)</th>
          </tr>
        </thead>
        <tbody>
          {matrix.sites.map((s) => (
            <tr key={s.siteId}>
              <td className="sticky left-0 bg-white">
                <span className="num font-semibold text-cfo-ink">{s.siteCode}</span>
                <span className="block text-[10px] text-cfo-muted">{s.siteName}</span>
              </td>
              <td className="num text-right">{s.liveBirds.toLocaleString('en-GB')}</td>
              <td className="num text-right">{pctStr(s.henDayPct)}</td>
              <td className="num text-right">{s.cratesSold.toLocaleString('en-GB')}</td>
              <td className="num text-right">{ngn(s.crateRevenueNgn)}</td>
              <td className="num text-right">{ngn(s.crateCostNgn)}</td>
              <td className={`num text-right font-semibold ${s.crateMarginPct !== null && Number(s.crateMarginPct) >= 0 ? 'text-cfo-green' : 'text-cfo-orange'}`}>{pctStr(s.crateMarginPct)}</td>
              <td className="num text-right">{s.fcr ?? '—'}</td>
              <td className="num text-right">{pctStr(s.mortalityPct)}</td>
              <td className="num text-right">{pctStr(s.dressingYieldPct)}</td>
              <td className="num text-right">{s.feedRunwayDays === null ? '—' : s.feedRunwayDays}</td>
            </tr>
          ))}
          <tr className="border-t border-cfo-line-2 font-bold">
            <td className="sticky left-0 bg-white">Group</td>
            <td className="num text-right">{matrix.group.liveBirds.toLocaleString('en-GB')}</td>
            <td className="num text-right">{pctStr(matrix.group.henDayPct)}</td>
            <td className="num text-right" colSpan={3}>{ngn(matrix.group.revenueNgn)}</td>
            <td className="num text-right">{ngn(matrix.group.grossMarginNgn)}</td>
            <td className="num text-right" colSpan={4}>feed {ngn(matrix.group.feedCostNgn)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Crate-cost breakdown
// ---------------------------------------------------------------------------

export function CrateCostBreakdownTable({ rows }: { rows: PoultryMatrix['crateCostBreakdown'] }) {
  if (rows.length === 0) return <p className="text-[12px] text-cfo-muted">No crate cost components in the period.</p>;
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="cfo-table w-full min-w-[400px] text-[11.5px]">
        <thead>
          <tr><th className="text-left">Component</th><th className="text-right">Amount</th><th className="text-right">Per crate</th><th className="text-right">Share</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td>{r.label}</td>
              <td className="num text-right">{ngn(r.amountNgn)}</td>
              <td className="num text-right">{r.perCrateNgn === null ? '—' : ngn(r.perCrateNgn)}</td>
              <td className="num text-right">{pctStr(r.sharePct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Exceptions ledger
// ---------------------------------------------------------------------------

export function ExceptionsList({ exceptions }: { exceptions: Array<{ code: string; severity: 'DANGER' | 'WARNING' | 'INFO'; message: string; href: string }> }) {
  if (exceptions.length === 0) {
    return (
      <p className="flex items-center gap-2 rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2.5 text-[12px] text-cfo-ink">
        <BsCheck2Circle className="text-cfo-green" aria-hidden /> No control exception was raised for this period.
      </p>
    );
  }
  return (
    <ul className="space-y-1.5">
      {exceptions.map((e, i) => {
        const tone = e.severity === 'DANGER' ? 'border-cfo-red/30 bg-cfo-red-soft text-cfo-red' : e.severity === 'WARNING' ? 'border-cfo-orange/30 bg-cfo-orange-soft text-cfo-orange' : 'border-cfo-line bg-cfo-surface-2 text-cfo-muted';
        return (
          <li key={`${e.code}-${i}`} className={`flex flex-wrap items-start gap-2 rounded-lg border px-3 py-2 text-[11.5px] ${tone}`}>
            {e.severity === 'INFO' ? <BsDashCircle className="mt-0.5 shrink-0" aria-hidden /> : <BsExclamationTriangle className="mt-0.5 shrink-0" aria-hidden />}
            <span className="min-w-0 flex-1">
              <span className="num block text-[10px] font-bold uppercase tracking-[0.08em]">{e.code}</span>
              <span className="block text-cfo-ink">{e.message}</span>
            </span>
            {e.href ? <Link href={e.href} className="shrink-0 text-[11px] font-bold underline underline-offset-2 print:hidden">Open</Link> : null}
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------
//  Container cost stack
// ---------------------------------------------------------------------------

export function ContainerStackTable({ lines }: { lines: Array<{ key: string; label: string; amountNgn: string; kind: 'ADD' | 'SUBTRACT' | 'TOTAL'; note: string }> }) {
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="cfo-table w-full min-w-[460px] text-[11.5px]">
        <thead>
          <tr><th className="text-left">Stack line</th><th className="text-right">Amount (NGN)</th><th className="text-left">Note</th></tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key} className={l.kind === 'TOTAL' ? 'border-t border-cfo-line-2 font-bold' : ''}>
              <td>{l.label}</td>
              <td className={`num text-right ${l.kind === 'SUBTRACT' ? 'text-cfo-red' : ''}`}>{l.kind === 'SUBTRACT' ? '−' : ''}{ngn(l.amountNgn)}</td>
              <td className="text-[10.5px] text-cfo-muted">{l.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
