/**
 * Route-transition skeleton.
 *
 * Geometry deliberately mirrors the real page: masthead, KPI row, then the
 * enterprise grid, so the swap from skeleton to data does not shift the layout.
 * Pure CSS shimmer — no JS, no layout thrash on a slow connection.
 */
function Bar({ w, h = 'h-3', tone = 'bg-slate-200/70' }: { w: string; h?: string; tone?: string }) {
  return <div className={`${h} ${w} ${tone} animate-pulse rounded`} />;
}

export default function DashboardLoading() {
  return (
    <div className="animate-[cfo-fade_180ms_ease-out_both]" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>

      {/* Masthead */}
      <div className="mb-6 border-b border-slate-200/80 pb-5">
        <Bar w="w-40" h="h-2.5" tone="bg-slate-200/60" />
        <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-2">
            <Bar w="w-64" h="h-6" />
            <Bar w="w-[22rem] max-w-full" h="h-3" tone="bg-slate-100" />
          </div>
          <div className="flex gap-2">
            <Bar w="w-24" h="h-9" tone="bg-slate-200/60" />
            <Bar w="w-28" h="h-9" tone="bg-slate-300/70" />
          </div>
        </div>
      </div>

      {/* KPI row */}
      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="surface p-5">
            <div className="flex items-start justify-between gap-3">
              <Bar w="w-24" h="h-2.5" tone="bg-slate-200/60" />
              <div className="h-9 w-9 animate-pulse rounded-xl bg-slate-100" />
            </div>
            <div className="mt-3"><Bar w="w-32" h="h-6" /></div>
            <div className="mt-2"><Bar w="w-20" h="h-2.5" tone="bg-slate-100" /></div>
            <div className="mt-4 border-t border-slate-100 pt-3"><Bar w="w-16" h="h-2.5" tone="bg-slate-100" /></div>
          </div>
        ))}
      </div>

      {/* Grid */}
      <div className="surface overflow-hidden">
        <div className="flex items-center gap-2 border-b border-slate-200/80 px-3 py-2">
          <Bar w="w-56" h="h-8" tone="bg-slate-100" />
          <div className="ml-auto flex gap-2">
            <Bar w="w-20" h="h-8" tone="bg-slate-100" />
            <Bar w="w-16" h="h-8" tone="bg-slate-100" />
          </div>
        </div>
        <div className="divide-y divide-slate-100">
          {Array.from({ length: 9 }).map((_, i) => (
            <div key={i} className="flex items-center gap-4 px-3 py-2.5">
              <Bar w="w-28" h="h-2.5" tone="bg-slate-200/60" />
              <Bar w="w-20" h="h-2.5" tone="bg-slate-100" />
              <Bar w="w-40" h="h-2.5" tone="bg-slate-100" />
              <div className="ml-auto"><Bar w="w-24" h="h-2.5" tone="bg-slate-200/60" /></div>
              <Bar w="w-16" h="h-4" tone="bg-slate-100" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
