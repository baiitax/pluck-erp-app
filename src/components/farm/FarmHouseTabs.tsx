'use client';

import { useState, type ReactNode } from 'react';

/**
 * Four-tab console shell for `/finance/farm-house`. The tab bodies are
 * server-rendered ReactNodes passed in already — the client layer only
 * switches which one is visible, so no query runs on the client.
 */
export default function FarmHouseTabs({
  financials, approvals, ias41, scorecard, approvalCount,
}: {
  financials: ReactNode;
  approvals: ReactNode;
  ias41: ReactNode;
  scorecard: ReactNode;
  approvalCount: number;
}) {
  const [tab, setTab] = useState<'financials' | 'approvals' | 'ias41' | 'scorecard'>('financials');
  const TABS = [
    { id: 'financials' as const, label: 'Financials' },
    { id: 'approvals' as const, label: 'Approval Centre' },
    { id: 'ias41' as const, label: 'IAS 41 Roll-forward' },
    { id: 'scorecard' as const, label: 'Manager Scorecard' },
  ];
  return (
    <section className="overflow-hidden rounded-2xl border border-[#DDE3DA] bg-white">
      <div role="tablist" aria-label="Farm-house views" className="flex flex-wrap gap-1 border-b border-[#DDE3DA] bg-[#EFF3ED] px-3 pt-3">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-t-lg px-3.5 py-2 text-[12px] font-bold transition-colors ${tab === t.id ? 'bg-white text-[#14200D] shadow-sm' : 'text-[#5F6B57] hover:text-[#14200D]'}`}
          >
            {t.label}
            {t.id === 'approvals' && approvalCount > 0 && <span className="ml-1.5 rounded-full bg-[#C68A12] px-1.5 py-0.5 text-[10px] text-white">{approvalCount}</span>}
          </button>
        ))}
      </div>
      <div className="p-4">
        {tab === 'financials' && financials}
        {tab === 'approvals' && approvals}
        {tab === 'ias41' && ias41}
        {tab === 'scorecard' && scorecard}
      </div>
    </section>
  );
}
