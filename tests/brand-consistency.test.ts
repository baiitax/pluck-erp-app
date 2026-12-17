import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BRAND_COLORS, CHART_SERIES, CHART_COLORS, LEGAL_ENTITY_NAME } from '@/lib/brand';
import { FONT_STACK, PDF_FONT, FONT_FAMILIES } from '@/lib/typography';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

/**
 * The brand is ONE system: a single type pairing and a single palette.
 *
 * These assertions pin the things that drifted before:
 *   · the HTML export letterhead hardcoded Helvetica while the PDF embedded
 *     Plus Jakarta Sans;
 *   · the HTML letterhead used its own green triplet (#2E451B / #22A455) while
 *     the PDF used the brand palette;
 *   · the app tokens were generic fintech navy/blue instead of the logo colours.
 */
describe('type is consistent across HTML and PDF', () => {
  it('names Plus Jakarta Sans and JetBrains Mono as the only two families', () => {
    expect(FONT_FAMILIES.sans).toBe('Plus Jakarta Sans');
    expect(FONT_FAMILIES.mono).toBe('JetBrains Mono');
    expect(FONT_STACK.sans).toContain('Plus Jakarta Sans');
    expect(FONT_STACK.mono).toContain('JetBrains Mono');
    expect(PDF_FONT).toEqual({ sans: 'Jakarta', mono: 'Mono' });
  });

  it('no component hardcodes Helvetica or a raw system stack for document type', () => {
    for (const rel of ['src/components/documents/ExportLetterhead.tsx', 'src/components/documents/DocumentShell.tsx']) {
      const src = read(rel);
      expect(src).not.toMatch(/Helvetica/);
      expect(src).not.toMatch(/font-family:\s*ui-sans-serif/);
      expect(src).toMatch(/FONT_STACK\.sans/);
    }
  });

  it('the HTML letterhead draws numerical cells in the mono face', () => {
    expect(read('src/components/documents/ExportLetterhead.tsx')).toMatch(/FONT_STACK\.mono/);
  });

  it('the app tokens resolve the two brand faces', () => {
    const css = read('src/app/globals.css');
    expect(css).toMatch(/--font-sans:\s*var\(--font-jakarta\)/);
    expect(css).toMatch(/--font-mono:\s*var\(--font-jetbrains\)/);
  });
});

describe('palette is consistent with the logo', () => {
  const css = read('src/app/globals.css');

  it('the app accent tokens are the brand green, not fintech blue', () => {
    expect(css).toMatch(/--color-cfo-blue:\s*#0c8838/i);
    expect(css).toMatch(/--color-cfo-green:\s*#0c8838/i);
    expect(css).toMatch(/--color-cfo-navy:\s*#111c09/i);
    expect(css).toMatch(/--color-cfo-bg:\s*#f5f7f4/i);
    expect(css).toMatch(/--color-cfo-surface-2:\s*#eff3ed/i);
    // the old fintech blue must be gone
    expect(css).not.toMatch(/#2563eb/i);
  });

  it('exposes the six brand colours as named tokens', () => {
    for (const token of ['--color-pluck-canopy-950', '--color-pluck-forest-900', '--color-pluck-forest-800', '--color-pluck-emerald-600', '--color-pluck-emerald-400', '--color-pluck-gold-600']) {
      expect(css).toContain(token);
    }
  });

  it('the HTML letterhead uses the same greens as the PDF letterhead', () => {
    const xl = read('src/components/documents/ExportLetterhead.tsx');
    expect(xl).toContain('#2C4418'); // forest primary
    expect(xl).toContain('#00BC60'); // emerald highlight
    for (const stale of ['#2E451B', '#22A455', '#2E6B21']) expect(xl).not.toContain(stale);
  });

  it('the chart palette is drawn from brand colours', () => {
    expect(CHART_SERIES[0]).toBe(CHART_COLORS.forest);
    expect(CHART_SERIES[1]).toBe(CHART_COLORS.emerald);
    expect(CHART_SERIES).toContain(CHART_COLORS.gold);
  });

  it('the chart components carry no stale palette hexes', () => {
    for (const rel of ['src/components/cfo/FinancialCharts.tsx', 'src/components/charts/InventoryDoughnut.tsx']) {
      const src = read(rel);
      for (const stale of ['#1d3218', '#306646', '#168643', '#2563EB', '#0B1220']) {
        expect(src).not.toContain(stale);
      }
    }
  });

  it('the legal entity renders without the legacy comma typo', () => {
    expect(LEGAL_ENTITY_NAME).toBe('PLUCK AGRO ALLIED LIMITED');
    expect(BRAND_COLORS.forest800).toBe('#2C4418');
    expect(BRAND_COLORS.emerald600).toBe('#0C8838');
  });
});
