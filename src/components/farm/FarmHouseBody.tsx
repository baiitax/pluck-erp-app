import Link from 'next/link';

import { BatchEconomicsChart, FarmMonthlyChart, type BatchEconPoint, type FarmMonthlyPoint } from '@/components/farm/FarmHouseCharts';
import FormShell from '@/components/forms/FormShell';
import SubmitButton from '@/components/forms/SubmitButton';
import ActionButton from '@/components/ui/ActionButton';
import { approveDailyLogAction, approveEggCollectionAction, approveFarmSaleAction, approveFeedMillingRunAction, approveFlockIntakeAction, approveInputTxAction, rejectFeedMillingRunAction } from '@/actions/farm';
import { db } from '@/lib/db';
import { moneyNGN, toDecimal } from '@/lib/money';
import type { FarmHousePack } from '@/lib/queries/farm-house';
import { COST_BUCKET_TO_GL_CODE, guardForRequest, loadGuardContext } from '@/services/fpa/pre-spend';

const money = (v: string) => moneyNGN(v, { code: false });

/** Tab 1 — six KPI cards, audited income statement, monthly + per-batch charts. */
export function FinancialsTab({ pack }: { pack: FarmHousePack }) {
  const k = pack.kpis;
  const is = pack.incomeStatement;
  const monthly: FarmMonthlyPoint[] = pack.monthly.map((m) => ({ label: m.label, revenue: Number(m.revenueNgn), feedVetCost: Number(m.feedVetCostNgn), margin: Number(m.marginNgn) }));
  const batchEcon: BatchEconPoint[] = pack.batchEconomics.filter((b) => Number(b.revenueNgn) !== 0 || Number(b.costNgn) !== 0).map((b) => ({ batchRef: b.batchRef, revenue: Number(b.revenueNgn), cost: Number(b.costNgn), margin: Number(b.marginNgn) }));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        {[
          { label: 'Revenue', value: money(k.revenueNgn), tone: 'text-[#0C8838]' },
          { label: 'Feed + vet cost', value: money(k.feedVetCostNgn), tone: '' },
          { label: 'Gross margin', value: money(k.grossMarginNgn), tone: Number(k.grossMarginNgn) >= 0 ? 'text-[#0C8838]' : 'text-rose-700' },
          { label: 'Biological asset', value: money(k.biologicalAssetNgn), tone: '' },
          { label: 'Egg inventory (IAS 2)', value: money(k.eggInventoryNgn), tone: '' },
          { label: 'Hen-day %', value: `${k.henDayProductionPct}%`, tone: '' },
        ].map((c) => (
          <div key={c.label} className="rounded-xl border border-[#DDE3DA] bg-white p-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#5F6B57]">{c.label}</p>
            <p className={`num mt-1.5 break-words text-[16px] font-bold ${c.tone}`}>{c.value}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-[#DDE3DA] bg-white p-4">
          <h3 className="text-[13px] font-bold">Poultry division income statement</h3>
          <dl className="mt-3 space-y-2 text-[12.5px]">
            {[
              ['Egg sales revenue (4130)', money(is.eggRevenueNgn)],
              ['Bird & manure revenue (4140)', money(is.birdManureRevenueNgn)],
              ['Total revenue', money(is.totalRevenueNgn)],
              ['Feed / vet COGS (5130)', money(is.feedVetCogsNgn)],
              ['Abnormal mortality loss (5140)', money(is.abnormalMortalityLossNgn)],
              ['Gross margin', money(is.grossMarginNgn)],
              ['Farm overhead (6120)', money(is.farmOverheadNgn)],
              ['Operating margin', money(is.operatingMarginNgn)],
            ].map(([label, value], i) => (
              <div key={label} className={`flex justify-between gap-2 border-b border-[#DDE3DA] pb-1.5 ${i === 2 || i === 5 || i === 7 ? 'font-bold' : ''}`}>
                <dt className="text-[#5F6B57]">{label}</dt>
                <dd className="num">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[11px] text-[#5F6B57]">Amortization posted to 1569 in period: {money(is.amortizationNgn)}.</p>
        </section>

        <section className="rounded-xl border border-[#DDE3DA] bg-white p-4">
          <h3 className="text-[13px] font-bold">Monthly revenue · feed-vet cost · margin</h3>
          <div className="mt-3"><FarmMonthlyChart data={monthly} /></div>
        </section>
      </div>

      <section className="rounded-xl border border-[#DDE3DA] bg-white p-4">
        <h3 className="text-[13px] font-bold">Per-batch unit economics &amp; ROI</h3>
        <div className="mt-3"><BatchEconomicsChart data={batchEcon} /></div>
        <div className="mt-4 overflow-x-auto print:overflow-visible">
          <table className="cfo-table">
            <thead><tr><th>Batch</th><th>Status</th><th className="text-right">Live</th><th className="text-right">Mortality %</th><th className="text-right">Carrying</th><th className="text-right">Revenue</th><th className="text-right">Cost</th><th className="text-right">Margin</th><th className="text-right">ROI %</th></tr></thead>
            <tbody>
              {pack.batchEconomics.map((b) => (
                <tr key={b.batchRef}>
                  <td className="font-mono text-[11px] font-semibold">{b.batchRef}</td>
                  <td><span className="cfo-pill cfo-pill-slate">{b.status.replaceAll('_', ' ')}</span></td>
                  <td className="cfo-num">{b.liveBirds.toLocaleString()}</td>
                  <td className="cfo-num">{b.mortalityPct}%</td>
                  <td className="cfo-num">{money(b.carryingBiologicalValueNgn)}</td>
                  <td className="cfo-num">{money(b.revenueNgn)}</td>
                  <td className="cfo-num">{money(b.costNgn)}</td>
                  <td className="cfo-num">{money(b.marginNgn)}</td>
                  <td className="cfo-num">{b.roiPct}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/** Tab 2 — the five approval queues with inline approve actions. */
export async function ApprovalsTab({ pack }: { pack: FarmHousePack }) {
  const q = pack.approvalQueues;
  const [pendingFlocks, pendingInputs, pendingSales, pendingLogs, pendingEggs, pendingMillingRuns, pendingExpensesRows] = await Promise.all([
    db.flockBatch.findMany({ where: { status: 'PENDING_APPROVAL' }, include: { farmSite: { select: { siteCode: true } } }, take: 50 }),
    db.farmInputTransaction.findMany({ where: { status: 'PENDING' }, include: { item: { select: { name: true } } }, take: 50 }),
    db.farmSaleOrder.findMany({ where: { approvalStatus: 'PENDING' }, take: 50 }),
    // ALL pending pen logs, abnormal or not — an ordinary daily log is the
    // farm's core record and it waits for the same CFO/Director sign-off.
    db.dailyFlockLog.findMany({
      where: { status: 'PENDING' },
      include: { flockBatch: { select: { batchRef: true } } },
      orderBy: { logDate: 'desc' },
      take: 50,
    }),
    db.dailyEggCollection.findMany({ where: { status: 'PENDING' }, include: { flockBatch: { select: { batchRef: true } } }, take: 50 }),
    // The pending milling runs themselves (not just a count) so the queue can
    // offer an approve/reject control per row.
    db.feedMillingRun.findMany({
      where: { status: 'PENDING' },
      include: {
        farmSite: { select: { siteCode: true } },
        outputItem: { select: { name: true, unitOfMeasure: true } },
        createdBy: { select: { fullName: true } },
      },
      orderBy: { millingDate: 'desc' },
      take: 50,
    }),
    db.expense.findMany({ where: { division: 'POULTRY_FARM', status: 'PENDING' }, select: { id: true, costBucket: true, amountNgn: true }, take: 50 }),
  ]);

  const pendingExpenses = pendingExpensesRows.length;

  //  Pre-spend budget guard against the POULTRY_FARM approved budget: a farm
  //  overhead awaiting sign-off is a real spend against the 5130/5140 budget,
  //  so the queue shows whether approving it busts the line before it posts.
  const farmGuards = new Map<string, { status: string; message: string }>();
  if (pendingExpensesRows.length > 0) {
    try {
      const ctx = await loadGuardContext(new Date().getUTCFullYear());
      for (const x of pendingExpensesRows) {
        const code = COST_BUCKET_TO_GL_CODE[x.costBucket] ?? null;
        const g = guardForRequest(ctx, { glAccountCode: code, division: 'POULTRY_FARM', amountNgn: x.amountNgn });
        farmGuards.set(x.id, { status: g.status, message: g.message });
      }
    } catch {
      // A guard failure must never break the approvals tab.
    }
  }
  const farmGuardOver = [...farmGuards.values()].filter((g) => g.status === 'WARN' || g.status === 'BLOCK').length;
  const farmGuardBlocked = [...farmGuards.values()].filter((g) => g.status === 'BLOCK').length;

  return (
    <div className="space-y-5">
      {pendingExpenses > 0 && (
        <div className={`rounded-xl border px-4 py-2.5 text-[12px] ${farmGuardBlocked > 0 ? 'border-rose-200 bg-rose-50 text-rose-900' : farmGuardOver > 0 ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-[#DDE3DA] bg-[#EFF3ED] text-[#2C4418]'}`}>
          <span className="font-bold">Farm overhead queue: {pendingExpenses}</span>
          <span className="ml-2">budget guard — {farmGuardBlocked} blocked, {farmGuardOver} over budget line</span>
          <span className="ml-1 text-[11px]">(approve at <Link href="/finance/expenses" className="font-semibold text-[#0C8838] hover:underline">/finance/expenses</Link>).</span>
        </div>
      )}

      <Queue title={`1 · Flock / DOC capitalisation (${q.flockCapitalisation})`} empty="No flocks awaiting capitalisation." columns={['Batch', 'Site', 'Birds', 'DOC cost', 'Decision']}>
        {pendingFlocks.map((f) => (
          <tr key={f.id}>
            <td className="font-mono text-[11px]">{f.batchRef}</td>
            <td>{f.farmSite.siteCode}</td>
            <td className="cfo-num">{f.initialBirdCount.toLocaleString()}</td>
            <td className="cfo-num">{moneyNGN(f.initialAcquisitionTotalNgn, { code: false })}</td>
            <td><ActionButton action={approveFlockIntakeAction} id={f.id} label={`Capitalise ${f.batchRef}`} className="inline-flex items-center gap-1.5 rounded-lg bg-[#0C8838] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0A6B2C] disabled:opacity-60" pendingLabel="Capitalising…">Capitalise (Dr 1550)</ActionButton></td>
          </tr>
        ))}
      </Queue>

      <Queue title={`2 · Feed / grain / vet procurement (${q.inputProcurement})`} empty="No input receipts awaiting approval." columns={['Receipt', 'Item', 'Type', 'Qty', 'Cost', 'Decision']}>
        {pendingInputs.map((t) => (
          <tr key={t.id}>
            <td className="font-mono text-[11px]">{t.txRef}</td>
            <td>{t.item.name}</td>
            <td>{String(t.txType).replaceAll('_', ' ')}</td>
            <td className="cfo-num">{toDecimal(t.qtyDelta).toFixed(3)}</td>
            <td className="cfo-num">{moneyNGN(t.totalCostNgn, { code: false })}</td>
            <td><ActionButton action={approveInputTxAction} id={t.id} label={`Approve input receipt ${t.txRef}`} className="inline-flex items-center gap-1.5 rounded-lg bg-[#0C8838] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0A6B2C] disabled:opacity-60" pendingLabel="Posting…">Approve</ActionButton></td>
          </tr>
        ))}
      </Queue>

      <Queue
        title={`3 · Daily pen logs awaiting approval (${q.penLogs})`}
        empty="No pen logs awaiting approval."
        columns={['Log', 'Batch', 'Date', 'Opening birds', 'Mortality / culled', 'Feed + vet cost', 'Write-off', 'Decision']}
      >
        {pendingLogs.map((l) => (
          <tr key={l.id}>
            <td className="font-mono text-[11px]">{l.logRef}</td>
            <td className="font-mono text-[11px]">{l.flockBatch.batchRef}</td>
            <td>{l.logDate.toLocaleDateString('en-GB')}</td>
            <td className="cfo-num">{l.openingBirds.toLocaleString()}</td>
            <td className="cfo-num">{l.mortalityCount}{l.culledCount > 0 ? ` / ${l.culledCount}` : ''}</td>
            <td className="cfo-num">{toDecimal(l.feedCostNgn).plus(toDecimal(l.medicationCostNgn)).toFixed(2)}</td>
            <td className="cfo-num">{moneyNGN(l.abnormalWriteOffNgn, { code: false })}</td>
            <td>
              {l.isAbnormalMortality && (
                <span className="cfo-pill cfo-pill-red mr-1.5">Abnormal · Dr 5140</span>
              )}
              <ActionButton
                action={approveDailyLogAction}
                id={l.id}
                label={`Approve pen log ${l.logRef}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0C8838] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0A6B2C] disabled:opacity-60"
                pendingLabel="Posting…"
              >
                {l.isAbnormalMortality ? 'Write off (Dr 5140)' : 'Approve'}
              </ActionButton>
            </td>
          </tr>
        ))}
      </Queue>

      <Queue title={`4 · Credit sales / bulk discounts (${q.farmSales})`} empty="No farm gate sales awaiting approval." columns={['Sale', 'Buyer', 'Method', 'Total', 'Discount', 'Decision']}>
        {pendingSales.map((s) => (
          <tr key={s.id}>
            <td className="font-mono text-[11px]">{s.saleRef}</td>
            <td>{s.buyerName}</td>
            <td>{String(s.paymentMethod).replaceAll('_', ' ')}</td>
            <td className="cfo-num">{moneyNGN(s.totalAmountNgn, { code: false })}</td>
            <td className="cfo-num">{moneyNGN(s.discountNgn, { code: false })}</td>
            <td><ActionButton action={approveFarmSaleAction} id={s.id} label={`Approve and post sale ${s.saleRef}`} className="inline-flex items-center gap-1.5 rounded-lg bg-[#0C8838] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0A6B2C] disabled:opacity-60" pendingLabel="Posting…">Approve &amp; post</ActionButton></td>
          </tr>
        ))}
      </Queue>

      <Queue title={`5 · Egg collections awaiting cost transfer (${q.eggCollections})`} empty="No egg collections awaiting approval." columns={['Collection', 'Batch', 'Good eggs', 'HDP %', 'Transfer']}>
        {pendingEggs.map((e) => (
          <tr key={e.id}>
            <td className="font-mono text-[11px]">{e.collectionRef}</td>
            <td className="font-mono text-[11px]">{e.flockBatch.batchRef}</td>
            <td className="cfo-num">{e.goodSalableEggs.toLocaleString()}</td>
            <td className="cfo-num">{toDecimal(e.henDayProductionPct).toFixed(2)}%</td>
            <td>
              <FormShell action={approveEggCollectionAction} className="flex items-center gap-1.5">
                <input type="hidden" name="id" value={e.id} />
                <input name="dailyLayingCostNgn" type="number" min={0} step="0.01" defaultValue="0.00" className="w-24 rounded border border-[#DDE3DA] px-1.5 py-1 text-[11px]" aria-label="Laying cost to transfer" />
                <SubmitButton>Transfer</SubmitButton>
              </FormShell>
            </td>
          </tr>
        ))}
      </Queue>

      <Queue
        title={`6 · Feed milling runs awaiting approval (${q.millingRuns})`}
        empty="No feed milling runs awaiting approval."
        columns={['Run', 'Site', 'Date', 'Ingredients in', 'Finished feed out', 'Loss', 'Batch cost', 'Output unit cost', 'Decision']}
      >
        {pendingMillingRuns.map((r) => (
          <tr key={r.id}>
            <td className="font-mono text-[11px]">{r.runRef}</td>
            <td>{r.farmSite.siteCode}</td>
            <td>{r.millingDate.toLocaleDateString('en-GB')}</td>
            <td className="cfo-num">{toDecimal(r.totalInputIngredientsKg).toFixed(3)} kg</td>
            <td className="cfo-num">{toDecimal(r.outputFinishedFeedKg).toFixed(3)} kg → {r.outputItem.name}</td>
            <td className="cfo-num">{toDecimal(r.millingLossKg).toFixed(3)} kg</td>
            <td className="cfo-num">{moneyNGN(r.totalBatchCostNgn, { code: false })}</td>
            <td className="cfo-num">{toDecimal(r.computedOutputUnitCostNgn).toFixed(4)}</td>
            <td>
              <div className="flex flex-col gap-1.5">
                <ActionButton
                  action={approveFeedMillingRunAction}
                  id={r.id}
                  label={`Approve feed milling run ${r.runRef}`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0C8838] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0A6B2C] disabled:opacity-60"
                  pendingLabel="Issuing & receiving…"
                >
                  Approve
                </ActionButton>
                <FormShell action={rejectFeedMillingRunAction} className="flex items-center gap-1.5">
                  <input type="hidden" name="id" value={r.id} />
                  <input
                    name="reason"
                    placeholder="rejection reason"
                    required
                    aria-label={`Rejection reason for ${r.runRef}`}
                    className="w-32 rounded border border-[#DDE3DA] px-1.5 py-1 text-[11px]"
                  />
                  <SubmitButton>Reject</SubmitButton>
                </FormShell>
              </div>
            </td>
          </tr>
        ))}
      </Queue>

      <p className="text-[11px] leading-5 text-[#5F6B57]">
        Every approval runs inside a serializable transaction with a row lock and writes an immutable audit entry.
        {q.millingRuns > 0 && (
          <> {q.millingRuns} feed milling run(s) also await approval — approving one issues its ingredients at AVCO and
          receives the finished feed into the store. </>
        )}
        {pendingExpenses > 0 && (
          <>
            {' '}The farm house overhead queue ({pendingExpenses}) is approved at{' '}
            <Link href="/finance/expenses" className="font-semibold text-[#0C8838] hover:underline">/finance/expenses</Link>{' '}
            (POULTRY_FARM division).
          </>
        )}
      </p>
    </div>
  );
}

function Queue({
  title,
  empty,
  columns,
  children,
}: {
  title: string;
  empty: string;
  /** Column headers — a queue row without labels is unreadable for a CFO. */
  columns: string[];
  children: React.ReactNode;
}) {
  const rows = (Array.isArray(children) ? children : [children]).filter(Boolean);
  return (
    <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
      <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h3 className="text-[13px] font-bold">{title}</h3></header>
      {rows.length === 0 ? (
        <p className="px-4 py-5 text-[12.5px] text-[#5F6B57]">{empty}</p>
      ) : (
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table">
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column} scope="col">{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Tab 3 — IAS 41 roll-forward per batch (the monthly amortization is posted from the page). */
export function Ias41Tab({ pack }: { pack: FarmHousePack }) {
  return (
    <div className="space-y-4">
      <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
        <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h3 className="text-[13px] font-bold">IAS 41 biological-asset roll-forward per batch</h3></header>
        {pack.rollForward.length === 0 ? <p className="px-4 py-6 text-[12.5px] text-[#5F6B57]">No flocks at or past point of lay yet.</p> : (
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Batch</th><th>Point of lay</th><th className="text-right">Frozen total</th><th className="text-right">Accum. amort.</th><th className="text-right">Carrying</th><th className="text-right">Residual floor</th><th className="text-right">Remaining amortizable</th><th className="text-right">Elapsed / life</th></tr></thead>
              <tbody>
                {pack.rollForward.map((r) => (
                  <tr key={r.batchRef}>
                    <td className="font-mono text-[11px] font-semibold">{r.batchRef}</td>
                    <td>{r.pointOfLayDate ?? '—'}</td>
                    <td className="cfo-num">{money(r.capitalizedPointOfLayTotalNgn)}</td>
                    <td className="cfo-num">{money(r.accumulatedAmortizationNgn)}</td>
                    <td className="cfo-num">{money(r.carryingBiologicalValueNgn)}</td>
                    <td className="cfo-num">{money(r.residualFloorNgn)}</td>
                    <td className="cfo-num">{money(r.remainingAmortizableNgn)}</td>
                    <td className="cfo-num">{r.elapsedMonths} / {r.expectedLayingMonths ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <p className="text-[11px] leading-5 text-[#5F6B57]">The frozen point-of-lay total is amortized monthly: min(remaining amortizable, (frozen total − live birds × residual) ÷ laying months), never below the residual floor. Use the “Post Monthly Layer Flock Amortization” control above to post the current month.</p>
    </div>
  );
}

/** Tab 4 — farm manager scorecard + filtered POULTRY_FARM audit stream. */
export function ScorecardTab({ pack }: { pack: FarmHousePack }) {
  return (
    <div className="space-y-4">
      <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
        <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h3 className="text-[13px] font-bold">Farm Manager scorecard</h3></header>
        {pack.scorecard.length === 0 ? <p className="px-4 py-6 text-[12.5px] text-[#5F6B57]">No farm managers appointed. Use + Appoint / Edit Farm Manager on /settings/users.</p> : (
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Manager</th><th>Site</th><th>Scope</th><th className="text-right">Log timeliness %</th><th className="text-right">Mortality vs target</th><th className="text-right">Breakage %</th><th className="text-right">Expense limit</th></tr></thead>
              <tbody>
                {pack.scorecard.map((m) => (
                  <tr key={m.managerCode}>
                    <td className="font-semibold">{m.fullName}</td>
                    <td>{m.siteName}</td>
                    <td className="text-[11.5px]">{m.canViewAllSites ? 'All sites' : 'Assigned sites'}</td>
                    <td className="cfo-num">{m.logTimelinessPct}%</td>
                    <td className="cfo-num">{m.mortalityVsTargetPct}% <span className="text-[10px] text-[#5F6B57]">/ {m.mortalityAlertThresholdPct}%</span></td>
                    <td className="cfo-num">{m.breakagePct}%</td>
                    <td className="cfo-num">{money(m.dailyExpenseLimitNgn)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
        <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h3 className="text-[13px] font-bold">POULTRY_FARM audit stream</h3></header>
        {pack.auditStream.length === 0 ? <p className="px-4 py-6 text-[12.5px] text-[#5F6B57]">No audit activity yet.</p> : (
          <div className="max-h-[420px] overflow-y-auto">
            <table className="cfo-table">
              <thead><tr><th>When</th><th>Actor</th><th>Entity</th><th>Action</th></tr></thead>
              <tbody>
                {pack.auditStream.map((a) => (
                  <tr key={a.id}>
                    <td className="text-[11px]">{new Date(a.createdAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</td>
                    <td className="text-[11.5px]">{a.actorName ?? a.actorRole ?? 'system'}</td>
                    <td className="text-[11px]">{a.entityType}</td>
                    <td className="text-[11px] font-semibold">{a.action.replaceAll('_', ' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
