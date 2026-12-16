/**
 * Shipment milestone stepper.
 *
 * Dispatch lifecycle, as stored in `dispatches.status`:
 *
 *   1 Dispatched   status = IN_TRANSIT (row created)   date: dispatch_date
 *   2 Offloaded    status = OFFLOADED
 *   3 Delivered    status = DELIVERED
 *
 * Only `dispatch_date` and `expected_arrival_date` are stored per stage, so the
 * stepper prints a date only where one exists — it never infers a stage date
 * from `updated_at`, which changes on any edit.
 */
const STAGES = [
  { key: 'DISPATCHED', label: 'Dispatched' },
  { key: 'OFFLOADED', label: 'Offloaded' },
  { key: 'DELIVERED', label: 'Delivered' },
] as const;

const STAGE_INDEX: Record<string, number> = {
  IN_TRANSIT: 0,
  OFFLOADED: 1,
  DELIVERED: 2,
};

export default function DispatchMilestoneStepper({
  status,
  dispatchDate,
  expectedArrivalDate,
}: {
  status: string;
  dispatchDate: string;
  expectedArrivalDate?: string | null;
}) {
  if (status === 'CANCELLED') {
    return (
      <div className="min-w-[124px]">
        <span className="jewel jewel-danger">Cancelled — stock returned</span>
        <p className="num mt-1 text-[9.5px] text-slate-400">raised {dispatchDate}</p>
      </div>
    );
  }

  const current = STAGE_INDEX[status] ?? 0;
  const complete = status === 'DELIVERED';

  return (
    <div
      className="min-w-[124px]"
      role="group"
      aria-label={`Milestone: ${STAGES[current]?.label ?? 'Dispatched'}, stage ${current + 1} of ${STAGES.length}`}
    >
      <div className="flex items-center">
        {STAGES.map((stage, index) => {
          const done = index <= current;
          return (
            <div key={stage.key} className="flex items-center">
              {index > 0 && (
                <span className={`h-[2px] w-4 ${index <= current ? 'bg-emerald-500' : 'bg-slate-200'}`} aria-hidden />
              )}
              <span
                title={stage.label}
                className={[
                  'grid h-3 w-3 place-items-center rounded-full border',
                  done ? 'border-emerald-500 bg-emerald-500' : 'border-slate-300 bg-white',
                  index === current && !complete ? 'ring-2 ring-emerald-500/25' : '',
                ].join(' ')}
              >
                {done && <span className="h-1 w-1 rounded-full bg-white" aria-hidden />}
              </span>
            </div>
          );
        })}
      </div>
      <p className="mt-1 text-[10px] font-semibold text-slate-700">
        {STAGES[current]?.label ?? 'Dispatched'}
        <span className="num font-normal text-slate-400"> · {current + 1}/{STAGES.length}</span>
      </p>
      <p className="num text-[9.5px] leading-3 text-slate-400">
        {status === 'IN_TRANSIT' && expectedArrivalDate ? `ETA ${expectedArrivalDate}` : `raised ${dispatchDate}`}
      </p>
    </div>
  );
}
