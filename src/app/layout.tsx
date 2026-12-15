import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

import './globals.css';
import InitialPreloader from '@/components/layout/InitialPreloader';

export const metadata: Metadata = {
  title: 'Pluck Agro Allied Limited — ERP',
  description:
    'Audit-grade ERP foundation for Pluck Agro Allied Limited: Gum Arabic / commodity export, IAS 2 costing, treasury and multi-currency ledgers.',
};

export const viewport: Viewport = {
  themeColor: '#1d3218',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-cfo-bg font-sans text-cfo-ink antialiased">
        <noscript><style>{'.brand-loader--overlay{display:none!important}'}</style></noscript>
        <InitialPreloader />
        {children}
      </body>
    </html>
  );
}
