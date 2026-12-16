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
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyCompact } from '@/lib/money';

export const metadata: Metadata = { title: 'Fixed Assets' };

export default async function FixedAssetsPage() {
  const session = await requirePermissionOrRedirect('assets.read');
  const canWrite = sessionCan(session, 'assets.write');

  const res = await runQuery(
    () => db.fixedAsset.findMany({
      orderBy: [{ status: 'asc' }, { purchaseDate: 'desc' }],
      select: { id: true, assetCode: true, assetName: true, category: true, purchaseDate: true, acquisitionCostNgn: true, accumulatedDepreciationNgn: true, impairmentNgn: true, netBookValueNgn: true, status: true, usefulLifeMonths: true, disposalDate: true, disposalProceedsNgn: true, notes: true },
    }),
    'FixedAssets',
  );
  const today = new Date().toISOString().slice(0, 10);
  const totalNbv = res.ok ? res.data.filter((a) => a.status !== 'DISPOSED').reduce((s, a) => s + Number(a.netBookValueNgn.toString()), 0) : 0;
  const totalCost = res.ok ? res.data.reduce((s, a) => s + Number(a.acquisitionCostNgn.toString()), 0) : 0;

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
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Total Cost</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{moneyCompact(totalCost, 'NGN')}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Net Book Value</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-green">{moneyCompact(totalNbv, 'NGN')}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Accumulated Depreciation</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-orange">{moneyCompact(totalCost - totalNbv, 'NGN')}</p></div>
          </div>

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
            rows={res.data}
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
        </>
      )}
    </div>
  );
}
