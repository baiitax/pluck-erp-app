'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTransition } from 'react';

export type DivisionView = 'CONSOLIDATED' | 'AGRO_EXPORT' | 'POULTRY_FARM';

const VIEWS: Array<{ id: DivisionView; label: string }> = [
  { id: 'CONSOLIDATED', label: 'Consolidated Group' },
  { id: 'AGRO_EXPORT', label: 'Gum Arabic Export' },
  { id: 'POULTRY_FARM', label: 'Poultry Farm' },
];

/**
 * Division segmented control for `/` and `/dashboard/executive`. URL-driven
 * (`?division=`), so the server component re-renders on the same period and
 * every figure on the page scopes to the selected division.
 */
export default function DivisionSegmentedControl({ value, preserve }: { value: DivisionView; preserve?: Record<string, string | undefined> }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [pending, startTransition] = useTransition();

  const select = (next: DivisionView) => {
    const params = new URLSearchParams(sp.toString());
    if (next === 'CONSOLIDATED') params.delete('division');
    else params.set('division', next);
    if (preserve) {
      for (const [k, v] of Object.entries(preserve)) {
        if (v === undefined) params.delete(k);
        else if (!params.has(k)) params.set(k, v);
      }
    }
    const qs = params.toString();
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname));
  };

  return (
    <div role="tablist" aria-label="Business division" className="inline-flex rounded-xl border border-cfo-line bg-white p-0.5">
      {VIEWS.map((v) => {
        const active = value === v.id;
        return (
          <button
            key={v.id}
            role="tab"
            type="button"
            aria-selected={active}
            disabled={pending}
            onClick={() => select(v.id)}
            className={`rounded-[10px] px-3 py-1.5 text-[11.5px] font-bold transition-colors ${active ? 'bg-[#111C09] text-white' : 'text-[#5F6B57] hover:text-[#14200D]'}`}
          >
            {v.label}
          </button>
        );
      })}
    </div>
  );
}
