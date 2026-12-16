'use client';

import { useCallback, useState, useTransition } from 'react';
import { BsArrowRepeat, BsChevronDown, BsChevronRight, BsExclamationTriangle } from 'react-icons/bs';

import { getProductAuditTrailAction } from '@/actions/inventory-audit-actions';
import type { AuditDrawerPayload, InventoryLedgerProduct, InventoryLedgerStageRow } from '@/lib/serializers';

export interface ExpandableInventoryLedgerProps {
  products: InventoryLedgerProduct[];
  season: string;
  year: number;
}

const TONE_PILL: Record<InventoryLedgerStageRow['controlTone'], string> = {
  ok: 'cfo-pill-green',
  warn: 'cfo-pill-orange',
  danger: 'cfo-pill-red',
};

function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}₦${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

function kg(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '000'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 3).padEnd(3, '000')}`;
}

const STAGE_STYLE: Record<InventoryLedgerStageRow['stage'], string> = {
  RAW: 'cfo-pill-blue',
  CLEAN: 'cfo-pill-green',
  WASTE: 'cfo-pill-slate',
};

/**
 * Product × stage physical inventory ledger.
 *
 * Columns: Product (yield % & waste %) | Stage | Opening | Inflow | Outflow |
 *          Closing | Unit Cost (₦/KG) | Carrying Value (₦) | Control Status.
 *
 * Clicking a product row expands an inline audit drawer that lazy-loads the
 * five source-transaction tabs through `getProductAuditTrailAction` — one
 * grouped query per tab on the server, cached per product for the session.
 */
export default function ExpandableInventoryLedger({ products, season, year }: ExpandableInventoryLedgerProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [trail, setTrail] = useState<Record<string, AuditDrawerPayload>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const loadTrail = useCallback(
    (productId: string) => {
      if (trail[productId] || loadingId === productId) return;
      setLoadingId(productId);
      startTransition(async () => {
        const res = await getProductAuditTrailAction({ productId, season, year: String(year) });
        startTransition(() => {
          setLoadingId(null);
          if (res.ok && res.payload) {
            setTrail((prev) => ({ ...prev, [productId]: res.payload as AuditDrawerPayload }));
          } else {
            setErrors((prev) => ({ ...prev, [productId]: res.error ?? 'Audit trail unavailable.' }));
          }
        });
      });
    },
    [loadingId, season, trail, year],
  );

  const toggle = (productId: string) => {
    const next = !expanded[productId];
    setExpanded((prev) => ({ ...prev, [productId]: next }));
    if (next) loadTrail(productId);
  };

  return (
    <section className="cfo-card overflow-hidden print:rounded-none print:border print:border-gray-900 print:shadow-none">
      <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
        <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
          Physical Inventory Ledger — Product × Stage (IAS 2)
        </h3>
        <p className="mt-0.5 max-w-3xl text-[11.5px] leading-relaxed text-cfo-muted">
          Opening + Inflow − Outflow = Closing for every product across RAW, CLEAN and WASTE. Every stage row names
          its product, so a row is never ambiguous when the table is scanned or printed. Click any product to open
          its inline audit drawer of source transactions.
        </p>
      </header>

      <div className="overflow-x-auto">
        <table className="cfo-table">
          <thead>
            <tr>
              <th className="text-left">Product (name · legacy code)</th>
              <th className="text-left">Stage</th>
              <th className="text-right">Opening Qty (KG)</th>
              <th className="text-right">Inflow</th>
              <th className="text-right">Outflow</th>
              <th className="text-right">Closing Qty (KG)</th>
              <th className="text-right">Unit Cost (₦/KG)</th>
              <th className="text-right">Carrying Value (₦)</th>
              <th className="text-left">Control Status</th>
            </tr>
          </thead>
          <tbody>
            {products.length === 0 && (
              <tr>
                <td colSpan={9} className="py-8 text-center text-[12px] text-cfo-muted">
                  No products on the master register.
                </td>
              </tr>
            )}

            {products.flatMap((product) => {
              const isOpen = expanded[product.productId] === true;
              const rows: React.ReactNode[] = [];

              rows.push(
                <tr
                  key={`${product.productId}-head`}
                  className="cursor-pointer bg-cfo-surface-2/60 align-middle hover:bg-cfo-blue-soft/40"
                  onClick={() => toggle(product.productId)}
                  aria-expanded={isOpen}
                  title={isOpen ? 'Collapse the source-transaction ledger' : 'Open the source-transaction ledger'}
                >
                  <td className="font-semibold text-cfo-ink">
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      {isOpen ? <BsChevronDown size={12} aria-hidden /> : <BsChevronRight size={12} aria-hidden />}
                      <span className="text-[12.5px] font-bold">{product.productName}</span>
                      <span className="rounded border border-cfo-line bg-white px-1 py-px font-mono text-[9.5px] font-medium text-cfo-muted">
                        {product.legacyCode}
                      </span>
                      {product.hasException && (
                        <BsExclamationTriangle size={12} className="text-cfo-red" aria-label="Control exception" />
                      )}
                    </span>
                    <span className="mt-0.5 block pl-5 text-[10.5px] text-cfo-muted">
                      Yield {product.yieldPct} · Waste {product.wastePct} · Unaccounted {product.unaccountedPct}
                    </span>
                  </td>
                  <td colSpan={7} className="text-right text-[11px] text-cfo-muted">
                    <span
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3 text-[11px] font-semibold transition-colors ${
                        isOpen
                          ? 'border-cfo-navy bg-cfo-navy text-white'
                          : 'border-cfo-line bg-white text-cfo-ink hover:bg-cfo-blue-soft'
                      }`}
                    >
                      {isOpen ? <BsChevronDown size={11} aria-hidden /> : <BsChevronRight size={11} aria-hidden />}
                      {isOpen ? 'Hide ledger' : 'View ledger'}
                    </span>
                  </td>
                </tr>,
              );

              for (const stage of product.stages) {
                rows.push(
                  <tr
                    key={stage.key}
                    className={`bg-white ${stage === product.stages[0] ? 'border-t border-cfo-line' : ''}`}
                  >
                    <td className="pl-6">
                      <span className="block text-[11.5px] font-semibold text-cfo-ink">{product.productName}</span>
                      <span className="block text-[10.5px] text-cfo-muted">
                        {stage.stage === 'WASTE'
                          ? 'By-products (8 grades)'
                          : stage.stage === 'CLEAN'
                            ? 'Finished clean grades'
                            : 'Unprocessed raw gum'}
                      </span>
                    </td>
                    <td>
                      <span className={`cfo-pill ${STAGE_STYLE[stage.stage]}`}>{stage.stage}</span>
                    </td>
                    <td className="cfo-num">{kg(stage.openingKg)}</td>
                    <td className="cfo-num">
                      <span className="font-semibold">+{kg(stage.inflowKg)}</span>
                      <span className="mt-0.5 block text-[10px] font-normal text-cfo-muted">{stage.inflowCaption}</span>
                    </td>
                    <td className="cfo-num">
                      <span className="font-semibold">−{kg(stage.outflowKg)}</span>
                      <span className="mt-0.5 block text-[10px] font-normal text-cfo-muted">{stage.outflowCaption}</span>
                    </td>
                    <td className={`cfo-num font-bold ${stage.closingKg.startsWith('-') ? 'text-cfo-red' : 'text-cfo-ink'}`}>
                      {kg(stage.closingKg)}
                    </td>
                    <td className="cfo-num">
                      {stage.unitCostNgnPerKg.startsWith('0.00') || stage.unitCostNgnPerKg === '0' ? (
                        <span
                          className="inline-flex items-center gap-1 font-semibold text-cfo-orange"
                          title="No cost basis: this cell carries stock quantity at a zero unit cost (no production or purchase in the period to value it)."
                        >
                          <BsExclamationTriangle size={10} aria-hidden />
                          0.00
                        </span>
                      ) : (
                        ngn(stage.unitCostNgnPerKg).replace('₦', '')
                      )}
                    </td>
                    <td className="cfo-num font-semibold">{ngn(stage.carryingValueNgn)}</td>
                    <td>
                      <span className={`cfo-pill ${TONE_PILL[stage.controlTone]}`}>{stage.controlStatus}</span>
                    </td>
                  </tr>,
                );
              }

              if (isOpen) {
                rows.push(
                  <tr key={`${product.productId}-drawer`} className="bg-cfo-surface-2/40">
                    <td colSpan={9} className="p-0">
                      <AuditDrawer
                        productId={product.productId}
                        loading={loadingId === product.productId && !trail[product.productId]}
                        payload={trail[product.productId]}
                        error={errors[product.productId]}
                        onRetry={() => {
                          setTrail((prev) => {
                            const next = { ...prev };
                            delete next[product.productId];
                            return next;
                          });
                          setErrors((prev) => {
                            const next = { ...prev };
                            delete next[product.productId];
                            return next;
                          });
                          setLoadingId(null);
                          loadTrail(product.productId);
                        }}
                      />
                    </td>
                  </tr>,
                );
              }

              return rows;
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
//  Audit drawer — 5 tabs
// ---------------------------------------------------------------------------

function AuditDrawer({
  productId,
  loading,
  payload,
  error,
  onRetry,
}: {
  productId: string;
  loading: boolean;
  payload?: AuditDrawerPayload;
  error?: string;
  onRetry: () => void;
}) {
  const [tabId, setTabId] = useState<AuditDrawerPayload['tabs'][number]['id']>('purchases');

  if (loading) {
    return (
      <div className="flex items-center gap-2 px-5 py-5 text-[12px] text-cfo-muted" role="status">
        <BsArrowRepeat size={13} className="animate-spin" aria-hidden />
        Loading source transactions for product {productId.slice(0, 8)}…
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div className="flex items-center justify-between gap-3 px-5 py-4">
        <p className="flex items-center gap-2 text-[12px] font-semibold text-cfo-red">
          <BsExclamationTriangle size={13} aria-hidden />
          DATA UNAVAILABLE — {error ?? 'Audit trail could not be loaded.'}
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11px] font-semibold text-cfo-ink hover:bg-cfo-surface-2"
        >
          Retry
        </button>
      </div>
    );
  }

  const activeTab = payload.tabs.find((t) => t.id === tabId) ?? payload.tabs[0];

  return (
    <div className="border-l-4 border-cfo-blue/40 bg-white px-4 py-3 print:hidden">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-cfo-muted">
          Audit Drawer · {payload.productName}
        </p>
        <span className="text-[10.5px] text-cfo-muted">Lazy-loaded source transactions</span>
      </div>

      <div role="tablist" aria-label="Source transaction tabs" className="mb-2 flex flex-wrap gap-1.5">
        {payload.tabs.map((tab) => {
          const active = tab.id === activeTab?.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTabId(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                active
                  ? 'bg-cfo-navy text-white'
                  : 'border border-cfo-line bg-white text-cfo-muted hover:bg-cfo-surface-2 hover:text-cfo-ink'
              }`}
            >
              {tab.label}
              <span
                className={`rounded px-1 text-[10px] tabular ${
                  active ? 'bg-white/15 text-white' : 'bg-cfo-surface-2 text-cfo-muted'
                }`}
              >
                {tab.rows.length}
              </span>
            </button>
          );
        })}
      </div>

      {!activeTab || activeTab.rows.length === 0 ? (
        <p className="rounded-lg bg-cfo-surface-2 px-3 py-2.5 text-[11.5px] text-cfo-muted">
          {activeTab?.emptyMessage ?? 'No records.'}
        </p>
      ) : (
        <div className="max-h-[320px] overflow-auto rounded-lg border border-cfo-line">
          <table className="cfo-table">
            <thead>
              <tr>
                {activeTab.columns.map((c, i) => (
                  <th key={c} className={i === 0 ? 'text-left' : i < 2 ? 'text-left' : 'text-right'}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {activeTab.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.cells.map((cell, ci) => (
                    <td
                      key={ci}
                      className={
                        ci >= 2 && /^[-₦0-9.,]+$/.test(cell.replaceAll(' ', '')) ? 'cfo-num' : ci === 1 ? 'font-mono text-[10.5px]' : ''
                      }
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
