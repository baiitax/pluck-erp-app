'use client';

import ErrorBoundaryView from '@/components/ui/ErrorBoundaryView';

/**
 * Financial fail-safe error boundary for the (dashboard) route group.
 *
 * When any Server Component or engine throws during render, the boundary
 * renders `DATA UNAVAILABLE` with the Next.js error digest — never a `₦0.00`
 * placeholder. The digest ties the screen to the server log entry.
 *
 * A tab left open across a deployment is not a ledger fault, and the shared
 * view separates the two before it says anything: see
 * `src/components/ui/ErrorBoundaryView.tsx`.
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorBoundaryView error={error} reset={reset} scope="dashboard" />;
}
