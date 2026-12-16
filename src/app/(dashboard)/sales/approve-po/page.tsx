import type { Metadata } from 'next';
import { BsHourglassSplit, BsInboxes, BsBoxSeam, BsCalendarX } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import EmptyState from '@/components/ui/EmptyState';
import KpiStatCard from '@/components/ui/KpiStatCard';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import Section from '@/components/ui/Section';
import DealAuthorizationDrawer from '@/components/sales/DealAuthorizationDrawer';
import { decidePurchaseOrderAction } from '@/actions/sales';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { Decimal, kgFormat, moneyUSD, toDecimal } from '@/lib/money';
import { getDealBasis } from '@/lib/queries/sales-progress';

export const metadata: Metadata = { title: 'Approve Purchase Orders' };

const daysSince = (date: Date) => Math.max(0, Math.floor((Date.now() - date.getTime()) / 86_400_000));

export default async function ApprovePoPage() {
  const session = await requirePermissionOrRedirect('po.approve');
  const res = await runQuery(
    async () => {
      const [pos, basis] = await Promise.all([
        db.purchaseOrder.findMany({
          orderBy: [{ poDate: 'asc' }, { createdAt: 'asc' }],
          select: {
            id: true, poNumber: true, poDate: true, currency: true, qtyKg: true, unitPrice: true, totalAmount: true, productId: true,
            freightAmount: true, incoterms: true, status: true, notes: true, bagsCount: true, bagSizeKg: true, createdById: true,
            customer: { select: { buyerName: true, companyName: true } },
            product: { select: { legacyCode: true, name: true } },
            createdBy: { select: { fullName: true } },
          },
        }),
        getDealBasis().catch(() => null),
      ]);
      return { pos, basis };
    },
    'ApprovePo',
  );

  const all = res.ok ? res.data.pos : [];
  const basis = res.ok ? res.data.basis : null;
  const pending = all.filter((p) => p.status === 'PENDING');
  const recent = all.filter((p) => p.status !== 'PENDING').slice(-12).reverse();

  const pendingUsd = pending
    .filter((p) => p.currency === 'USD')
    .reduce((a, p) => a.plus(toDecimal(p.totalAmount.toString())), new Decimal(0));
  const pendingKg = pending.reduce((a, p) => a.plus(toDecimal(p.qtyKg.toString())), new Decimal(0));
  const oldest = pending[0] ? daysSince(pending[0].poDate) : null;

  const costBasisFor = (productId: string) => ({
    cleanCostPerKg: basis?.products[productId]?.cleanCostPerKg ?? null,
    closingCleanKg: basis?.products[productId]?.closingCleanKg ?? null,
    fx: basis && Number(basis.fx) > 0 ? basis.fx : null,
    fxSource: basis?.fxSource ?? 'No FX rate on file',
  });

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Purchase Order Approval Queue"
        description="Authorising a PO recognises the receivable and contract revenue. Open a deal to see its arithmetic, its IAS 2 margin and the stock available to ship it before you sign."
      />
      {!res.ok ? (
        <DataUnavailable message="PO approval queue could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <KpiStatCard
              label="Awaiting authorisation"
              value={pending.length.toLocaleString('en-GB')}
              sub="Contracts that cannot reach revenue yet"
              icon={<BsInboxes size={16} />}
              tone={pending.length > 0 ? 'warning' : 'positive'}
              source="purchase_orders.status = PENDING"
            />
            <KpiStatCard
              label="Value in the queue"
              value={moneyUSD(pendingUsd)}
              sub="USD contracts only"
              icon={<BsHourglassSplit size={16} />}
              tone="info"
              source="SUM(purchase_orders.total_amount) · PENDING, USD"
              exact={pendingUsd.toFixed(2)}
            />
            <KpiStatCard
              label="Tonnage to authorise"
              value={kgFormat(pendingKg)}
              sub="Physical cover still to be committed"
              icon={<BsBoxSeam size={16} />}
              tone="neutral"
              source="SUM(purchase_orders.qty_kg) · PENDING"
              exact={pendingKg.toFixed(3)}
            />
            <KpiStatCard
              label="Oldest in queue"
              value={oldest === null ? '—' : `${oldest} d`}
              sub={pending[0] ? `PO ${pending[0].poNumber} raised ${pending[0].poDate.toLocaleDateString('en-GB')}` : 'Queue is clear'}
              icon={<BsCalendarX size={16} />}
              tone={oldest !== null && oldest > 14 ? 'negative' : 'neutral'}
              source="datediff(today, purchase_orders.po_date)"
            />
          </div>

          <Section
            title="Deals awaiting a decision"
            description={
              basis
                ? `Margins use the IAS 2 clean unit cost · ${basis.basisLabel}. FX: ${basis.fxSource}.`
                : 'Cost basis is unavailable right now, so margins are withheld rather than estimated.'
            }
            actions={<span className="cfo-pill cfo-pill-orange">{pending.length} awaiting</span>}
          >
            {pending.length === 0 ? (
              <EmptyState
                title="Queue is clear"
                description="Every purchase order has been authorised or declined. New contracts land here the moment they are raised."
                actionLabel="Back to the PO ledger"
                actionHref="/sales/purchase-orders"
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {pending.map((p) => {
                  const qty = toDecimal(p.qtyKg.toString());
                  const unit = toDecimal(p.unitPrice.toString());
                  const freight = toDecimal(p.freightAmount.toString());
                  const stored = toDecimal(p.totalAmount.toString());
                  const expected = qty.times(unit).plus(freight);
                  const arithmeticOk = expected.minus(stored).abs().lte('0.01');
                  const age = daysSince(p.poDate);

                  return (
                    <article key={p.id} className="surface flex flex-col p-4">
                      <header className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-mono text-[12px] font-semibold text-slate-900">{p.poNumber}</p>
                          <p className="truncate text-[12.5px] font-medium text-slate-700">{p.customer.companyName ?? p.customer.buyerName}</p>
                          <p className="truncate text-[11px] text-slate-500">{p.product.legacyCode} · {p.product.name}</p>
                        </div>
                        <div className="flex flex-col items-end gap-1">
                          <span className="cfo-pill cfo-pill-slate">{p.incoterms}</span>
                          <span className={`jewel ${age > 14 ? 'jewel-danger' : age > 7 ? 'jewel-warn' : 'jewel-neutral'}`}>{age} d in queue</span>
                        </div>
                      </header>

                      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <div className="well px-2.5 py-2">
                          <dt className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">Quantity</dt>
                          <dd className="num mt-0.5 text-[12px] font-semibold text-slate-900">{kgFormat(qty)}</dd>
                        </div>
                        <div className="well px-2.5 py-2">
                          <dt className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">Unit price</dt>
                          <dd className="num mt-0.5 text-[12px] font-semibold text-slate-900"><Money value={p.unitPrice} currency={p.currency} /></dd>
                        </div>
                        <div className="well px-2.5 py-2">
                          <dt className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">Freight</dt>
                          <dd className="num mt-0.5 text-[12px] text-slate-700"><Money value={p.freightAmount} currency={p.currency} /></dd>
                        </div>
                        <div className="well px-2.5 py-2">
                          <dt className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">Contract total</dt>
                          <dd className="num mt-0.5 text-[12px] font-bold text-slate-900"><Money value={p.totalAmount} currency={p.currency} /></dd>
                        </div>
                      </dl>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className={`jewel ${arithmeticOk ? 'jewel-pos' : 'jewel-danger'}`}>
                          {arithmeticOk ? '✓ arithmetic ties' : '⚠ total ≠ qty × unit + freight'}
                        </span>
                        <span className="jewel jewel-neutral">raised by {p.createdBy.fullName}</span>
                        <span className="text-[10px] text-slate-400">{p.poDate.toLocaleDateString('en-GB')}</span>
                      </div>

                      <footer className="mt-3 flex items-center justify-end gap-2 border-t border-slate-200/80 pt-3">
                        <DealAuthorizationDrawer
                          po={{
                            id: p.id,
                            poNumber: p.poNumber,
                            poDateLabel: p.poDate.toLocaleDateString('en-GB'),
                            customer: p.customer.companyName ?? p.customer.buyerName,
                            product: `${p.product.legacyCode} · ${p.product.name}`,
                            qtyKg: p.qtyKg.toString(),
                            unitPrice: p.unitPrice.toString(),
                            freightAmount: p.freightAmount.toString(),
                            totalAmount: p.totalAmount.toString(),
                            currency: p.currency as 'NGN' | 'USD',
                            incoterms: p.incoterms,
                            createdBy: p.createdBy.fullName,
                            notes: p.notes,
                            bagsCount: p.bagsCount,
                            bagSizeKg: p.bagSizeKg ? p.bagSizeKg.toString() : null,
                            selfCaptured: p.createdById === session.userId,
                          }}
                          basis={costBasisFor(p.productId ?? '')}
                          action={decidePurchaseOrderAction}
                        />
                      </footer>
                    </article>
                  );
                })}
              </div>
            )}
          </Section>

          <Section title="Recent decisions" description="The last twelve contracts that left the queue, newest first.">
            <DataTable
              columns={[
                { key: 'po', header: 'PO', render: (p) => <span className="font-mono text-[11px]">{p.poNumber}</span> },
                { key: 'date', header: 'Date', render: (p) => p.poDate.toLocaleDateString('en-GB') },
                { key: 'customer', header: 'Customer', render: (p) => p.customer.companyName ?? p.customer.buyerName },
                { key: 'qty', header: 'Qty', num: true, render: (p) => kgFormat(p.qtyKg) },
                { key: 'total', header: 'Total', num: true, render: (p) => <Money value={p.totalAmount} currency={p.currency} /> },
                { key: 'status', header: 'Status', render: (p) => <Pill status={p.status} /> },
              ]}
              rows={recent}
              rowKey={(p) => p.id}
              empty="No decisions recorded yet."
            />
          </Section>
        </>
      )}
    </div>
  );
}
