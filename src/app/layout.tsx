import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { JetBrains_Mono, Plus_Jakarta_Sans } from 'next/font/google';

import './globals.css';
import InitialPreloader from '@/components/layout/InitialPreloader';

/**
 * Dual-font institutional pairing:
 *   Plus Jakarta Sans — UI, headings, prose. Tight tracking, 400/500/600/700.
 *   JetBrains Mono    — every financial figure, weight, FX rate and reference
 *                       code, so digits line up to the kobo in every column.
 * Both are downloaded at build time and self-hosted, so the app makes no
 * runtime request to Google and the type never flashes.
 */
const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  display: 'swap',
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-jakarta',
});

const jetbrains = JetBrains_Mono({
  subsets: ['latin'],
  display: 'swap',
  weight: ['400', '500', '600'],
  variable: '--font-jetbrains',
});

export const metadata: Metadata = {
  title: 'Pluck Agro Allied Limited — ERP',
  description:
    'Audit-grade ERP foundation for Pluck Agro Allied Limited: Gum Arabic / commodity export, IAS 2 costing, treasury and multi-currency ledgers.',
};

export const viewport: Viewport = {
  themeColor: '#111c09',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${jakarta.variable} ${jetbrains.variable}`}>
      <body className="min-h-screen bg-cfo-bg font-sans text-cfo-ink antialiased">
        <noscript><style>{'.brand-loader--overlay{display:none!important}'}</style></noscript>
        <InitialPreloader />
        {children}
      </body>
    </html>
  );
}
