import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import ChartFrame from '@/components/charts/ChartFrame';
import FxChart from '@/components/charts/FxChart';
import FormShell from '@/components/forms/FormShell';
import { Field, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createFxRateAction } from '@/actions/treasury';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { resolveFx } from '@/services/fx-engine';

export const metadata: Metadata = { title: 'FX Rates' };

export default async function FxRatesPage() {
  const session = await requirePermissionOrRedirect('fx.read');
  const canWrite = sessionCan(session, 'fx.write');

  const res = await runQuery(async () => {
    const rates = await db.fxRate.findMany({
      orderBy: { effectiveDate: 'desc' },
      take: 120,
      select: { id: true, rateNgnPerUsd: true, effectiveDate: true, source: true, createdBy: { select: { fullName: true } }, approvedBy: { select: { fullName: true } } },
    });
    const allAsc = [...rates].reverse();
    const bundle = resolveFx(
      allAsc.map((r) => ({ id: r.id, rateNgnPerUsd: r.rateNgnPerUsd.toString(), effectiveDate: r.effectiveDate })),
      { reportingDate: new Date(), periodStart: new Date(Date.now() - 30 * 86400_000), periodEnd: new Date() },
    );
    return { rates, bundle };
  }, 'FxRates');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Treasury & Capital"
        title="FX Rates (NGN per USD)"
        description="One rate per effective date. The FX engine derives spot, period-average and closing rates; USD balances, receivables and investments revalue at closing."
      />
      {!res.ok ? (
        <DataUnavailable message="FX rates could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Spot (latest)</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">₦{res.data.bundle.spot?.toNumber().toLocaleString() ?? '—'}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Closing</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">₦{res.data.bundle.closing?.toNumber().toLocaleString() ?? '—'}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Period average</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">₦{res.data.bundle.average?.toNumber().toLocaleString() ?? '—'}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Observations</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{res.data.rates.length}</p></div>
          </div>

          <ChartFrame title="NGN/USD Trend" height={250}>
            <FxChart data={[...res.data.rates].reverse().map((r) => ({ date: r.effectiveDate.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }), rate: Number(r.rateNgnPerUsd.toString()) }))} />
          </ChartFrame>

          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Effective date</th><th className="text-right">Rate (₦/USD)</th><th>Source</th><th>Recorded by</th><th>Approved by</th></tr></thead>
              <tbody>
                {res.data.rates.map((r) => (
                  <tr key={r.id}>
                    <td>{r.effectiveDate.toLocaleDateString('en-GB')}</td>
                    <td className="cfo-num font-bold">₦{Number(r.rateNgnPerUsd.toString()).toLocaleString()}</td>
                    <td>{r.source ?? '—'}</td>
                    <td>{r.createdBy?.fullName ?? '—'}</td>
                    <td>{r.approvedBy?.fullName ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {canWrite && (
            <Section title="Record FX Rate" description="A rate is unique per effective date; a duplicate date is rejected to keep the revaluation deterministic.">
              <FormShell action={createFxRateAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Effective date"><TextInput name="effectiveDate" type="date" defaultValue={today} required /></Field>
                <Field label="Rate (NGN per USD)"><TextInput name="rateNgnPerUsd" type="number" step="0.0001" min="1" required /></Field>
                <Field label="Source"><TextInput name="source" placeholder="e.g. CBN official / parallel market" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Save Rate</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
