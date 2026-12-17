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
import { postAmortizationAction } from '@/actions/farm';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { getFarmHousePack } from '@/lib/queries/farm-house';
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
