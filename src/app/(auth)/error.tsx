'use client';

import ErrorBoundaryView from '@/components/ui/ErrorBoundaryView';

/**
 * Error boundary for the auth routes. The login form is the likeliest tab to
 * be left open across a deployment, so a stale action id lands here rather
 * than on the dashboard boundary.
 */
export default function AuthError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorBoundaryView error={error} reset={reset} scope="auth" />;
}
