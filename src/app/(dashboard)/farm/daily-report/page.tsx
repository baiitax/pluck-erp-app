import type { Metadata } from 'next';
import Link from 'next/link';

import { FarmHero, FarmSubnav } from '@/components/farm/FarmNav';
import FarmDailyReportBody from '@/components/farm/FarmDailyReportBody';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import PdfLink from '@/components/ui/PdfLink';
import { generateFarmDailyReportAction } from '@/actions/farm-report';
import { db } from '@/lib/db';
import { moneyNGN } from '@/lib/money';
import { requireFarmOrRedirect, sessionCan } from '@/lib/session';
import { resolveFarmScope } from '@/lib/farm-scope';
import { getFarmDailyReport, getFarmDailyReports, previewFarmDayReport, todayIso } from '@/lib/queries/farm-daily-report';

export const metadata: Metadata = { title: 'Farm Daily Report' };
export const maxDuration = 30;

/**
 * `/farm/daily-report` — the farm's own daily management report, and the
 * archive of every report it has issued.
 *
 * The page is a document, not a dashboard: pick a day, preview what the pen
 * logs, egg collections, gate sales and expenses say for it, then GENERATE it
 * to freeze the day into an archived report that can be printed or sent to
 * management as a PDF. A day may be generated more than once; the earlier
 * version is kept and marked superseded.
 */
export default async function FarmDailyReportPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; report?: string; site?: string }>;
}) {
  const session = await requireFarmOrRedirect();
  const params = await searchParams;
  const scope = await resolveFarmScope(session);
  const canCapture = sessionCan(session, 'farm.capture');
  const today = todayIso();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.date ?? '') ? (params.date as string) : today;
  const siteFilter = params.site && params.site !== 'ALL' ? params.site : null;

  // The archive is SCOPED: a manager assigned to Kano must not read Abuja's
  // frozen reports. `siteWhere` was previously computed and then `void`ed, so
  // the scope was thrown away and `getFarmDailyReports(60)` returned every
  // site's archive to every reader.
  const archiveScope = scope.allSites ? null : scope.siteIds;
  const [report, reports, sites, dayPreview] = await Promise.all([
    params.report ? getFarmDailyReport(params.report, archiveScope) : Promise.resolve(null),
    getFarmDailyReports(60, archiveScope),
    db.farmSite.findMany({
      where: scope.allSites ? { isActive: true } : { id: { in: scope.siteIds } },
      select: { id: true, siteCode: true, name: true },
      orderBy: { siteCode: 'asc' },
    }),
    // Preview the selected day (or show the archived report when one is open).
    params.report ? Promise.resolve(null) : previewFarmDayReport(date, siteFilter),
  ]);

  const visible = reports; // the archive, newest first

  return (
    <div className="space-y-5 text-[#14200D]">
      <FarmHero
        title="Farm Daily Report"
        subtitle="The day's record on one page: population movement, mortality, eggs, feed and vet, gate cash and the closing farm valuation. Generate a day to freeze it, then print it or share the PDF with management."
        badge={<span className="rounded-full bg-[#00BC60]/20 px-2.5 py-1 text-[11px] font-bold text-[#00BC60] ring-1 ring-inset ring-[#00BC60]/30">{visible.length} archived</span>}
      >
        <div className="border-t border-white/10 px-5 py-3 sm:px-6">
          <FarmSubnav current="/farm/daily-report" />
        </div>
      </FarmHero>

      {/* Generate a day */}
      <section className="rounded-xl border border-[#DDE3DA] bg-white p-4 print:hidden">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="text-[13px] font-bold">Generate a report for a day</h2>
            <p className="mt-1 text-[11.5px] leading-5 text-[#5F6B57]">
              The report is built from what is already recorded — nothing is typed twice. Choose a day and a scope and generate it.
              Re-generating a day that already has a report creates version 2 and marks version 1 superseded; the old report is kept.
            </p>
          </div>
          {canCapture && (
            <FormShell action={generateFarmDailyReportAction} className="flex flex-wrap items-end gap-2">
              <Field label="Reporting date">
                <TextInput name="reportDate" type="date" required defaultValue={date} max={today} className="w-40" />
              </Field>
              <Field label="Scope">
                <Select name="farmSiteId" defaultValue={siteFilter ?? ''} className="w-52">
                  <option value="">All sites (consolidated)</option>
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Notes">
                <TextInput name="notes" placeholder="Optional note for management" className="w-52" />
              </Field>
              <SubmitButton>Generate daily report</SubmitButton>
            </FormShell>
          )}
        </div>
      </section>

      {/* The archived report (open) or the live preview of the chosen day */}
      {report ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DDE3DA] bg-[#EFF3ED] px-4 py-2.5 print:hidden">
            <p className="text-[11.5px] text-[#5F6B57]">
              Viewing archived report <span className="font-mono font-semibold text-[#14200D]">{report.reportRef}</span>
              {report.status === 'SUPERSEDED' && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">SUPERSEDED</span>}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <PdfLink
                href={`/api/pdf/farm-daily-report/${report.id}`}
                label="Download this daily report as PDF"
                caption="Share as PDF"
              />
              <Link href={`/farm/daily-report?date=${report.reportDate}`} className="text-[11.5px] font-bold text-[#0C8838] hover:underline">
                Back to the live day
              </Link>
            </div>
          </div>
          <FarmDailyReportBody
            payload={report.payload}
            reportDate={report.reportDate}
            siteLabel={report.siteLabel}
            version={report.version}
            status={report.status}
            reportRef={report.reportRef}
            preparedByName={report.preparedByName}
            generatedAt={report.generatedAt}
          />
        </>
      ) : dayPreview ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DDE3DA] bg-white px-4 py-2.5 print:hidden">
            <p className="text-[11.5px] text-[#5F6B57]">
              Live preview for <span className="num font-semibold text-[#14200D]">{date}</span> — not yet issued. Generate it above to freeze and archive it.
            </p>
            <a href="#archive" className="text-[11.5px] font-bold text-[#0C8838] hover:underline">Go to the archive</a>
          </div>
          <FarmDailyReportBody
            payload={dayPreview.payload}
            reportDate={date}
            siteLabel={dayPreview.siteLabel}
            version={0}
            status="PREVIEW"
            reportRef="LIVE PREVIEW — not issued"
          />
        </>
      ) : null}

      {/* Archive — every generated report */}
      <section id="archive" className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DDE3DA] px-4 py-2.5">
          <h2 className="text-[13px] font-bold">Archive — all generated reports</h2>
          <span className="text-[11px] text-[#5F6B57]">Newest first · superseded versions kept</span>
        </header>
        {visible.length === 0 ? (
          <p className="px-4 py-8 text-center text-[12.5px] text-[#5F6B57]">
            No daily report has been generated yet. Choose a day above and generate the first one.
          </p>
        ) : (
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Reference</th>
                  <th>Scope</th>
                  <th className="text-right">Closing birds</th>
                  <th className="text-right">Intake</th>
                  <th className="text-right">Mortality</th>
                  <th className="text-right">Eggs</th>
                  <th className="text-right">Gate sales</th>
                  <th className="text-right">Farm value</th>
                  <th className="text-right">Alerts</th>
                  <th>Status</th>
                  <th>Prepared by</th>
                  <th aria-label="Open" />
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id}>
                    <td className="num text-[11.5px] font-semibold">{r.reportDate}</td>
                    <td className="font-mono text-[10.5px]">{r.reportRef}</td>
                    <td className="text-[11px]">{r.siteLabel}</td>
                    <td className="cfo-num">{r.closingBirds.toLocaleString()}</td>
                    <td className="cfo-num">{r.totalIntakeHeads.toLocaleString()}</td>
                    <td className="cfo-num">{r.totalMortality.toLocaleString()}</td>
                    <td className="cfo-num">{r.eggsCollected.toLocaleString()}</td>
                    <td className="cfo-num">{moneyNGN(r.gateSalesNgn, { code: false })}</td>
                    <td className="cfo-num">{moneyNGN(String(Number(r.biologicalValueNgn) + Number(r.eggRoomValueNgn)), { code: false })}</td>
                    <td className={`cfo-num ${r.alertCount > 0 ? 'font-bold text-[#C68A12]' : ''}`}>{r.alertCount}</td>
                    <td>
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${r.status === 'SUPERSEDED' ? 'bg-amber-100 text-amber-900' : 'bg-[#EFF3ED] text-[#2C4418]'}`}>
                        {r.status === 'SUPERSEDED' ? 'Superseded' : `Current · v${r.version}`}
                      </span>
                    </td>
                    <td className="text-[11px]">{r.preparedByName ?? '—'}</td>
                    <td>
                      <Link href={`/farm/daily-report?report=${r.id}`} className="text-[11.5px] font-bold text-[#0C8838] hover:underline">
                        Open
                      </Link>
                    </td>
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
