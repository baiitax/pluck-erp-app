/**
 * A tiny pre-spend budget-guard badge. Renders nothing when there is no guard
 * verdict (a queue row with no budget context stays clean) — no fabricated
 * status, no colour without a reason.
 */
export default function GuardPill({
  guard,
  className = '',
}: {
  guard: { status: string; message?: string } | null;
  className?: string;
}) {
  if (!guard) return null;
  const tone =
    guard.status === 'OK'
      ? 'bg-emerald-100 text-emerald-800'
      : guard.status === 'BLOCK'
        ? 'bg-rose-100 text-rose-700'
        : guard.status === 'NO_BUDGET'
          ? 'bg-slate-100 text-slate-600'
          : 'bg-amber-100 text-amber-800';
  return (
    <span
      title={guard.message}
      className={`${className} inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-bold ${tone}`}
    >
      budget: {guard.status}
    </span>
  );
}
