import type { Metadata } from 'next';
import Link from 'next/link';
import { BsPlusCircle, BsFileEarmarkPdf } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import RepriceForm from '@/components/forms/RepriceForm';
import { createInvestmentAction, updateInvestmentPriceAction, liquidateInvestmentAction } from '@/actions/treasury';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { Decimal, moneyCompact } from '@/lib/money';
import { getClosingFxRate } from '@/services/fx-engine';
import DecisionForm from '@/components/forms/DecisionForm';

export const metadata: Metadata = { title: 'Investments' };

const TYPES = ['SHARES', 'REAL_ESTATE', 'BONDS', 'COMMODITIES', 'CRYPTO', 'OTHER'] as const;

export default async function InvestmentsPage() {
  const session = await requireFinanceOrRedirect();
  const canWrite = sessionCan(session, 'investments.write');

  const res = await runQuery(async () => {
    const [investments, fx] = await Promise.all([
      db.investment.findMany({
        orderBy: [{ status: 'asc' }, { purchaseDate: 'desc' }],
        select: {
          id: true, assetName: true, assetType: true, currency: true, quantity: true, purchaseDate: true,
          purchaseCost: true, currentUnitPrice: true, currentValue: true, status: true, description: true,
          managedBy: { select: { fullName: true } },
        },
      }),
      getClosingFxRate(new Date()),
    ]);
    return { investments, fx };
  }, 'Investments');
  const today = new Date().toISOString().slice(0, 10);
  const fx = res.ok ? new Decimal(res.data.fx.rateNgnPerUsd) : null;
  const active = res.ok ? res.data.investments.filter(i => i.status === 'ACTIVE') : [];
  const totalCost = active.reduce((a, i) => a.plus(new Decimal(i.purchaseCost.toString()).times(i.currency === 'USD' ? fx! : 1)), new Decimal(0));
  const totalValue = active.reduce((a, i) => a.plus(new Decimal(i.currentValue.toString()).times(i.currency === 'USD' ? fx! : 1)), new Decimal(0));

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Treasury & Capital"
        title="Investments Portfolio"
        description="Shares, bonds, real estate and other holdings. Investments are an EV component; USD holdings revalue at closing FX, and share prices are re-based qty × unit price on each reprice."
              actions={
          <Link
            href="/documents/investment-report/all"
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50"
          >
            <BsFileEarmarkPdf size={13} aria-hidden /> Investment report PDF
          </Link>
        }
/>
      {!res.ok ? (
        <DataUnavailable message="Investments could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{[['Principal invested', totalCost], ['Current valuation', totalValue], ['Unrealized P&L', totalValue.minus(totalCost)]].map(([label, value]) => <div className="cfo-card cfo-card-pad" key={String(label)}><p className="cfo-kpi-label">{String(label)}</p><p className="font-bold">{moneyCompact(value as Decimal, 'NGN')}</p></div>)}</div>
          <DataTable
            columns={[
              { key: 'name', header: 'Asset', render: (i) => <>{i.assetName}{i.description && <span className="block text-[10.5px] text-cfo-muted">{i.description}</span>}</> },
              { key: 'type', header: 'Type', render: (i) => <span className="cfo-pill cfo-pill-slate">{i.assetType.replaceAll('_', ' ')}</span> },
              { key: 'ccy', header: 'Ccy', render: (i) => i.currency },
              { key: 'qty', header: 'Units', num: true, render: (i) => i.quantity ? i.quantity.toFixed(4) : '—' },
              { key: 'cost', header: 'Cost', num: true, render: (i) => <Money value={i.purchaseCost} currency={i.currency as 'NGN' | 'USD'} /> },
              { key: 'price', header: 'Current unit price', num: true, render: (i) => i.currentUnitPrice ? <Money value={i.currentUnitPrice} currency={i.currency as 'NGN' | 'USD'} /> : '—' },
              { key: 'value', header: 'Current value', num: true, render: (i) => <Money value={i.currentValue} currency={i.currency as 'NGN' | 'USD'} className="font-bold" /> },
              { key: 'status', header: 'Status', render: (i) => <Pill status={i.status} /> },
              { key: 'reprice', header: '', render: (i) => i.status === 'ACTIVE' && canWrite ? <><RepriceForm id={i.id} action={updateInvestmentPriceAction} isShares={i.assetType === 'SHARES'} /><DecisionForm action={liquidateInvestmentAction} id={i.id} approveLabel="Mark liquidated" /></> : null },
            ]}
            rows={res.data.investments}
            rowKey={(i) => i.id}
            empty="No investments recorded."
          />

          {canWrite && (
            <Section title="Add Investment" description="Shares use quantity × unit price; other assets use purchase cost. Initial market value equals purchase cost.">
              <FormShell action={createInvestmentAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Asset name"><TextInput name="assetName" required /></Field>
                <Field label="Asset type"><Select name="assetType" defaultValue="SHARES">{TYPES.map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}</Select></Field>
                <Field label="Currency"><Select name="currency" defaultValue="NGN"><option value="NGN">NGN</option><option value="USD">USD</option></Select></Field>
                <Field label="Purchase date"><TextInput name="purchaseDate" type="date" defaultValue={today} required /></Field>
                <Field label="Quantity (units)"><TextInput name="quantity" type="number" step="0.0001" min="0" /></Field>
                <Field label="Purchase unit price"><TextInput name="purchaseUnitPrice" type="number" step="0.0001" min="0" /></Field>
                <Field label="Purchase cost (total)"><TextInput name="purchaseCost" type="number" step="0.01" min="0" required /></Field>
                <input type="hidden" name="currentUnitPrice" value="" />
                <input type="hidden" name="currentValue" value="0" />
                <Field label="Description"><TextArea name="description" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Add Investment</SubmitButton></div>
              </FormShell>
              <p className="mt-2 text-[11px] text-cfo-muted">{fx ? `Closing FX: ₦${fx.toFixed(4)}/USD` : 'No FX rate on file.'}</p>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
