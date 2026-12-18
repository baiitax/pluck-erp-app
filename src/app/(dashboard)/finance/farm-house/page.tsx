import type { Metadata } from 'next';
import Link from 'next/link';

import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import FarmHouseTabs from '@/components/farm/FarmHouseTabs';
import { ApprovalsTab, FinancialsTab, Ias41Tab, ScorecardTab } from '@/components/farm/FarmHouseBody';
import PageHeader from '@/components/ui/PageHeader';
import PdfLink from '@/components/ui/PdfLink';
import FarmDocPreview from '@/components/farm/FarmDocPreview';
import PeriodFilter from '@/components/ui/PeriodFilter';
import { postAmortizationAction, reclassifyFarmExpensesAction } from '@/actions/farm';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { getFarmHousePack } from '@/lib/queries/farm-house';
import { listUnassignedFarmExpenses } from '@/services/farm-expense-reclass';
import { requireFarmFinanceOrRedirect } from '@/lib/session';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Farm House Finance' };
export const maxDuration = 30;

/**
 * `/finance/farm-house` — the poultry division's consolidated financial pack.
 * DIRECTOR and CFO only (finance-only prefix, server-guarded here).
 */
export default async function FarmHousePage({ searchParams }: { searchParams: Promise<{ season?: string; year?: string; site?: string; currency?: string }> }) {
  await requireFarmFinanceOrRedirect();
  const params = await searchParams;
  const season = parseSeason(params.season);
  const year = parseYear(params.year, defaultYearFor(season));
  const period = resolvePeriod(season, year);
  const siteFilter = params.site && params.site !== 'ALL' ? params.site : null;

  const pack = await getFarmHousePack({ start: period.start, end: period.end, label: period.label }, siteFilter);
  const approvalCount = Object.values(pack.approvalQueues).reduce((a, b) => a + b, 0);
  const monthValue = new Date().toISOString().slice(0, 7);
  // POULTRY_FARM expenses with no farm site — the rows the single-site daily
  // report excludes and names in its alert. The CFO/Director can assign them.
  const unassigned = await listUnassignedFarmExpenses();

  return (
    <div className="space-y-5 text-[#14200D]">
      <PageHeader
        eyebrow="Finance & Governance · Poultry Farm Division"
        title="Farm House Financial Pack"
        description="Consolidated poultry-division statements, the approval centre, the IAS 41 biological-asset roll-forward and the farm-manager scorecard. Every figure is posted from the double-entry poultry journal."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <FarmDocPreview type="farm-house-financial-pack" id={monthValue} can />
            <PdfLink
              href={`/api/pdf/report/farm-house-financial-pack/${monthValue}`}
              label="Download the farm house financial pack as PDF"
              caption="Financial pack PDF"
            />
            <PeriodFilter season={season} year={year} years={yearOptions(new Date().getUTCFullYear(), 2023)} />
          </div>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DDE3DA] bg-[#EFF3ED] px-4 py-2.5 text-[12px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-[#5F6B57]">Site:</span>
          <div className="flex flex-wrap gap-1.5">
            <Link href={`?season=${season}&year=${year}${''}`} className={`rounded-lg px-2.5 py-1 font-semibold ${!siteFilter ? 'bg-[#0C8838] text-white' : 'bg-white text-[#5F6B57] ring-1 ring-[#DDE3DA]'}`}>All sites</Link>
            {pack.sites.map((s) => (
              <Link key={s.id} href={`?season=${season}&year=${year}&site=${s.id}`} className={`rounded-lg px-2.5 py-1 font-semibold ${siteFilter === s.id ? 'bg-[#0C8838] text-white' : 'bg-white text-[#5F6B57] ring-1 ring-[#DDE3DA]'}`}>{s.siteCode}</Link>
            ))}
          </div>
        </div>
        <span className="text-[#5F6B57]">{period.label} · <span className="num">{moneyNGN(pack.kpis.revenueNgn)}</span> revenue · <span className="num">{pack.kpis.liveBirds.toLocaleString()}</span> live birds</span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DDE3DA] bg-white px-4 py-3">
        <div>
          <p className="text-[12px] font-bold">Post Monthly Layer Flock Amortization</p>
          <p className="text-[11px] text-[#5F6B57]">Posts the current month’s layer amortization across every laying flock (Dr 5130 / Cr 1569), floored at the residual value.</p>
        </div>
        <FormShell action={postAmortizationAction} className="flex items-end gap-2">
          <Field label="Period month"><TextInput name="periodMonth" type="month" required defaultValue={monthValue} className="w-40" /></Field>
          <SubmitButton>Post amortization</SubmitButton>
        </FormShell>
      </div>

      {unassigned.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
          <h2 className="text-[13px] font-bold text-amber-900">
            {unassigned.length} farm expense(s) are not attributed to any site
          </h2>
          <p className="mt-1 text-[11.5px] text-amber-800">
            A single-site daily report excludes these costs and names them in its alert. Assign them to a site to
            include them — every assignment is audited with the before/after row state.
          </p>
          <FormShell action={reclassifyFarmExpensesAction} className="mt-3 space-y-2">
            <div className="max-h-56 overflow-y-auto overflow-x-auto print:overflow-visible rounded border border-amber-200 bg-white">
              <table className="cfo-table">
                <thead>
                  <tr><th>&nbsp;</th><th>Ref</th><th>Date</th><th>Description</th><th className="text-right">Amount ₦</th></tr>
                </thead>
                <tbody>
                  {unassigned.map((x) => (
                    <tr key={x.id}>
                      <td><input type="checkbox" name="expenseId" value={x.id} aria-label={`Select ${x.expenseRef}`} /></td>
                      <td className="font-mono text-[11px]">{x.expenseRef}</td>
                      <td className="text-[11.5px]">{x.expenseDate}</td>
                      <td className="text-[11.5px]">{x.description}</td>
                      <td className="cfo-num">{moneyNGN(x.amountNgn, { code: false })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-end gap-2">
              <Field label="Assign to site">
                <Select name="farmSiteId" required>
                  <option value="">Choose a site…</option>
                  {pack.sites.map((st) => (
                    <option key={st.id} value={st.id}>{st.siteCode} — {st.name}</option>
                  ))}
                </Select>
              </Field>
              <SubmitButton>Assign selected expenses</SubmitButton>
            </div>
          </FormShell>
        </section>
      )}

      <FarmHouseTabs
        approvalCount={approvalCount}
        financials={<FinancialsTab pack={pack} />}
        approvals={<ApprovalsTab pack={pack} />}
        ias41={<Ias41Tab pack={pack} />}
        scorecard={<ScorecardTab pack={pack} />}
      />

      <p className="text-[11px] leading-5 text-[#5F6B57]">Internal management view · all amounts in NGN unless stated · biological assets at cost less amortization (IAS 41), egg-room stock at moving-average cost (IAS 2). The poultry journal is the single source for every statement on this page.</p>
    </div>
  );
}
