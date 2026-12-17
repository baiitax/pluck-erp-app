import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import RecordActions from '@/components/ui/RecordActions';
import { toFormValues } from '@/lib/crud/spec';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createFixedAssetAction } from '@/actions/treasury';
import { disposeFixedAssetAction, postDepreciationAction } from '@/actions/fixed-assets';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyCompact, toDecimal } from '@/lib/money';
import { annualChargeNgn, monthKey, type DepreciableAsset } from '@/services/depreciation-engine';

export const metadata: Metadata = { title: 'Fixed Assets' };

export default async function FixedAssetsPage() {
  const session = await requirePermissionOrRedirect('assets.read');
  const canWrite = sessionCan(session, 'assets.write');

  const res = await runQuery(
    async () => {
      const [assets, depreciations] = await Promise.all([
        db.fixedAsset.findMany({
          orderBy: [{ status: 'asc' }, { purchaseDate: 'desc' }],
          select: { id: true, assetCode: true, assetName: true, category: true, purchaseDate: true, acquisitionCostNgn: true, accumulatedDepreciationNgn: true, impairmentNgn: true, netBookValueNgn: true, status: true, usefulLifeMonths: true, disposalDate: true, disposalProceedsNgn: true, notes: true },
        }),
        db.fixedAssetDepreciation.findMany({
          orderBy: [{ periodMonth: 'desc' }],
          take: 24,
          select: { id: true, fixedAssetId: true, periodMonth: true, amountNgn: true, netBookValueAfterNgn: true },
        }),
      ]);
      return { assets, depreciations };
    },
    'FixedAssets',
  );
  const assets = res.ok ? res.data.assets : [];
  const depreciations = res.ok ? res.data.depreciations : [];
  const today = new Date().toISOString().slice(0, 10);
  const active = assets.filter((a) => a.status !== 'DISPOSED');
  const totalNbv = active.reduce((s, a) => s + Number(a.netBookValueNgn.toString()), 0);
  const totalCost = assets.reduce((s, a) => s + Number(a.acquisitionCostNgn.toString()), 0);
  const totalAccum = active.reduce((s, a) => s + Number(a.accumulatedDepreciationNgn.toString()), 0);
  const totalImpairment = active.reduce((s, a) => s + Number(a.impairmentNgn.toString()), 0);
  const totalAnnual = active.reduce((s, a) => s + Number(annualChargeNgn(a as unknown as DepreciableAsset).toString()), 0);
  const currentMonth = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, '0')}`;
  // Depreciable assets only. Land is indefinite-life by IAS 16 and is never
  // charged, so it is not "missing" depreciation and must not trip the warning.
  const isDepreciable = (a: (typeof active)[number]) => {
    const cat = (a.category ?? '').trim().toLowerCase();
    return !cat.includes('land');
  };
  const depreciable = active.filter(isDepreciable);
  const neverDepreciated = depreciable.filter(
    (a) => !a.usefulLifeMonths || Number(a.accumulatedDepreciationNgn.toString()) === 0,
  );
  const noLifeCount = depreciable.filter((a) => !a.usefulLifeMonths).length;
  const postedDepreciable = new Set(
    depreciations.filter((d) => monthKey(d.periodMonth) === currentMonth).map((d) => d.fixedAssetId),
  );
  const postedCount = depreciable.filter((a) => postedDepreciable.has(a.id)).length;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Treasury & Capital"
        title="Fixed Asset Register"
        description="Plant, vehicles, warehouse and equipment. NBV = cost − accumulated depreciation − impairment, enforced ≥ 0. NBV feeds enterprise valuation."
      />
      {!res.ok ? (
        <DataUnavailable message="Fixed asset register could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Total Cost</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{moneyCompact(totalCost, 'NGN')}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Net Book Value</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-green">{moneyCompact(totalNbv, 'NGN')}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Accumulated Depreciation</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-orange">{moneyCompact(totalAccum, 'NGN')}</p>{totalImpairment > 0 && <p className="mt-0.5 text-[10.5px] text-cfo-muted">Impairment {moneyCompact(totalImpairment, 'NGN')}</p>}</div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Annual Charge</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{moneyCompact(totalAnnual, 'NGN')}</p><p className="mt-0.5 text-[10.5px] text-cfo-muted">Straight line · {postedCount}/{depreciable.length} depreciable assets posted for {currentMonth}</p></div>
          </div>

          {neverDepreciated.length > 0 && (
            <div role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-950">
              <strong>{neverDepreciated.length} depreciable asset{neverDepreciated.length === 1 ? '' : 's'} carry no depreciation charged{noLifeCount > 0 ? `, ${noLifeCount} with no useful life set` : ''}.</strong>{' '}
              Net book value equals gross cost for {neverDepreciated.length === 1 ? 'that asset' : 'those assets'}, which overstates book net assets and the P&amp;L by the charge that has not been posted. Set a useful life on each asset, then post a depreciation run below.
              <span className="block text-[10.5px] text-amber-800">Land is indefinite-life and is not depreciated, so it is excluded from this count.</span>
            </div>
          )}

          <DataTable
            columns={[
              { key: 'code', header: 'Code', render: (a) => <span className="font-mono text-[11px] font-semibold">{a.assetCode}</span> },
              { key: 'name', header: 'Asset', render: (a) => <>{a.assetName}<span className="block text-[10.5px] text-cfo-muted">{a.category ?? 'Uncategorised'} · acquired {a.purchaseDate.toLocaleDateString('en-GB')}</span></> },
              { key: 'cost', header: 'Cost', num: true, render: (a) => <Money value={a.acquisitionCostNgn} currency="NGN" /> },
              { key: 'dep', header: 'Acc. Dep.', num: true, render: (a) => <Money value={a.accumulatedDepreciationNgn} currency="NGN" /> },
              { key: 'imp', header: 'Impairment', num: true, render: (a) => <Money value={a.impairmentNgn} currency="NGN" /> },
              { key: 'nbv', header: 'NBV', num: true, render: (a) => <Money value={a.netBookValueNgn} currency="NGN" className="font-bold" /> },
              { key: 'life', header: 'Life (mo)', num: true, render: (a) => a.usefulLifeMonths ?? '—' },
              { key: 'status', header: 'Status', render: (a) => <Pill status={a.status} /> },
              { key: 'actions', header: '', className: 'w-10', render: (a) => (
                <RecordActions
                  entity="fixedAsset"
                  id={a.id}
                  reference={a.assetCode}
                  status={a.status}
                  values={toFormValues('fixedAsset', a)}
                />
              ) },
            ]}
            rows={assets}
            rowKey={(a) => a.id}
            empty="No fixed assets registered."
          />

          {canWrite && (
            <Section title="Register Fixed Asset" description="NBV is computed server-side: cost − accumulated depreciation − impairment, floored at zero.">
              <FormShell action={createFixedAssetAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Asset code"><TextInput name="assetCode" required placeholder="e.g. FA-2026-014" /></Field>
                <Field label="Asset name"><TextInput name="assetName" required /></Field>
                <Field label="Category"><TextInput name="category" placeholder="Plant & Machinery / Vehicle / Building" /></Field>
                <Field label="Purchase date"><TextInput name="purchaseDate" type="date" defaultValue={today} required /></Field>
                <Field label="Acquisition cost (NGN)"><TextInput name="acquisitionCostNgn" type="number" step="0.01" min="0.01" required /></Field>
                <Field label="Accumulated depreciation"><TextInput name="accumulatedDepreciationNgn" type="number" step="0.01" min="0" defaultValue="0" /></Field>
                <Field label="Impairment"><TextInput name="impairmentNgn" type="number" step="0.01" min="0" defaultValue="0" /></Field>
                <Field label="Useful life (months)"><TextInput name="usefulLifeMonths" type="number" step="1" min="1" /></Field>
                <Field label="Notes"><TextArea name="notes" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Register Asset</SubmitButton></div>
              </FormShell>
            </Section>
          )}

          {canWrite && (
            <Section
              title="Post Depreciation"
              description="Straight line: (cost − residual) ÷ useful life, whole months from the acquisition month, floored so NBV never goes below the impairment line. Posts one ledger row per asset per month and one DEPRECIATION expense for the run — both in one transaction."
            >
              <FormShell action={postDepreciationAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Month to depreciate">
                  <TextInput name="month" type="month" defaultValue={currentMonth} required />
                </Field>
                <Field label="Mode">
                  <select name="mode" defaultValue="month" className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px]">
                    <option value="month">This month only</option>
                    <option value="catchUp">Catch up — every unposted month to date</option>
                  </select>
                </Field>
                <Field label="Notes"><TextArea name="notes" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Post depreciation</SubmitButton></div>
              </FormShell>
              <p className="mt-2 text-[11px] leading-5 text-cfo-muted">
                Catch-up posts one row per asset per month from its acquisition month, so the history is auditable rather than a single lump.
                An asset with no useful life set is skipped and named in the result — it is never given an assumed life.
              </p>
            </Section>
          )}

          {canWrite && active.length > 0 && (
            <Section title="Dispose of an Asset" description="Records the disposal date and proceeds and freezes the asset's NBV. The gain or loss on disposal is proceeds less net book value at disposal.">
              <FormShell action={disposeFixedAssetAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Asset">
                  <select name="assetId" required defaultValue="" className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px]">
                    <option value="" disabled>Select an asset…</option>
                    {active.map((a) => (
                      <option key={a.id} value={a.id}>{a.assetCode} · {a.assetName} · NBV {moneyCompact(a.netBookValueNgn, 'NGN')}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Disposal date"><TextInput name="disposalDate" type="date" defaultValue={today} required /></Field>
                <Field label="Proceeds (NGN)"><TextInput name="disposalProceedsNgn" type="number" step="0.01" min="0" defaultValue="0" required /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record disposal</SubmitButton></div>
                <Field label="Notes"><TextArea name="notes" /></Field>
              </FormShell>
            </Section>
          )}

          <Section title="Depreciation Ledger" description="Posted charges, most recent first: one row per asset per month, with the net book value after the charge. The table shows the latest 24 rows; the full ledger is on the asset record.">
            {depreciations.length === 0 ? (
              <p className="text-[12px] text-cfo-muted">No depreciation has been posted yet.</p>
            ) : (
              <div className="overflow-x-auto print:overflow-visible">
                <table className="cfo-table">
                  <thead>
                    <tr>
                      <th className="text-left">Month</th>
                      <th className="text-left">Asset</th>
                      <th className="text-right">Charge</th>
                      <th className="text-right">NBV after</th>
                    </tr>
                  </thead>
                  <tbody>
                    {depreciations.map((d) => {
                      const asset = assets.find((a) => a.id === d.fixedAssetId);
                      return (
                        <tr key={d.id}>
                          <td className="tabular">{monthKey(d.periodMonth)}</td>
                          <td>{asset ? `${asset.assetCode} · ${asset.assetName}` : d.fixedAssetId}</td>
                          <td className="cfo-num">{moneyCompact(d.amountNgn, 'NGN')}</td>
                          <td className="cfo-num">{moneyCompact(d.netBookValueAfterNgn, 'NGN')}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
