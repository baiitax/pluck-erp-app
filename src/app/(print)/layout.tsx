import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: { default: 'Pluck Agro Allied Limited — Print', template: '%s · Pluck Agro Print' },
};

/**
 * Print route group: no sidebar, no topbar — clean A4 document canvas.
 * Auth is still enforced per page via `requirePermissionOrRedirect`.
 * The document toolbar is marked `no-print` so it vanishes on paper.
 */
export default function PrintLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-cfo-bg py-6 print:bg-white print:py-0">
      <div className="mx-auto w-full max-w-[210mm] print:max-w-none">
        {children}
      </div>
    </div>
  );
}
