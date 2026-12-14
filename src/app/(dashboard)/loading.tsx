/**
 * Route-level loading skeleton — mirrors the executive layout: header strip,
 * 4-card control ribbon, KPI grid, bridge card and ledger table. Shown while
 * a Server Component streams after a period change or navigation.
 */
export default function DashboardLoading() {
  return (
    <div className="animate-pulse space-y-5" role="status" aria-label="Loading financial data">
      {/* Header */}
      <div className="space-y-2">
        <div className="h-3 w-32 rounded bg-cfo-line" />
        <div className="h-7 w-80 rounded-lg bg-cfo-line" />
        <div className="h-3 w-full max-w-xl rounded bg-cfo-line/70" />
      </div>

      {/* Control status ribbon */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="cfo-card cfo-card-pad">
            <div className="h-2.5 w-24 rounded bg-cfo-line" />
            <div className="mt-3 h-5 w-36 rounded bg-cfo-line" />
            <div className="mt-2 h-2.5 w-28 rounded bg-cfo-line/70" />
          </div>
        ))}
      </div>

      {/* Movement chain */}
      <div className="cfo-card cfo-card-pad">
        <div className="h-3 w-48 rounded bg-cfo-line" />
        <div className="mt-3 flex gap-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-20 flex-1 rounded-xl bg-cfo-surface-2" />
          ))}
        </div>
      </div>

      {/* Balance sheet KPI grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="cfo-card cfo-card-pad">
            <div className="h-2.5 w-20 rounded bg-cfo-line" />
            <div className="mt-3 h-5 w-28 rounded bg-cfo-line" />
            <div className="mt-2 h-2.5 w-24 rounded bg-cfo-line/70" />
          </div>
        ))}
      </div>

      {/* P&L strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="cfo-card cfo-card-pad">
            <div className="h-2.5 w-24 rounded bg-cfo-line" />
            <div className="mt-3 h-5 w-32 rounded bg-cfo-line" />
          </div>
        ))}
      </div>

      {/* Valuation bridge + chart */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <div className="h-64 rounded-[18px] bg-cfo-navy/90" />
        <div className="cfo-card cfo-card-pad xl:col-span-2">
          <div className="h-3 w-40 rounded bg-cfo-line" />
          <div className="mt-3 space-y-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-4 rounded bg-cfo-surface-2" />
            ))}
          </div>
        </div>
      </div>

      {/* Ledger table */}
      <div className="cfo-card overflow-hidden">
        <div className="border-b border-cfo-line px-4 py-3">
          <div className="h-3 w-56 rounded bg-cfo-line" />
        </div>
        <div className="space-y-2 p-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-6 rounded bg-cfo-surface-2" />
          ))}
        </div>
      </div>
    </div>
  );
}
