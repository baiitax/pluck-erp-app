import { describe, expect, it } from 'vitest';

import { renderToBuffer } from '@react-pdf/renderer';
import { Document, Text, View } from '@react-pdf/renderer';

import { LETTERHEAD_METRICS } from '@/lib/brand';
import PluckLetterheadPage from '@/lib/pdf/PluckLetterheadPage';
import { registerPdfFonts } from '@/lib/pdf/fonts';

/**
 * The legacy HTML sheet was a single fixed-height page with `overflow: hidden`,
 * so a long table printed underneath the footer ribbon. The PDF stationery
 * reserves the footer band by padding the content zone; a 55-row table must
 * therefore flow onto page 2 rather than collide.
 *
 * Counting pages from the raw PDF is awkward, so this asserts the invariant the
 * layout depends on: the content zone (page height − top − bottom padding) ends
 * ABOVE the footer band, and the top of the content starts below the header.
 */
describe('letterhead safe content zone', () => {
  const A4_HEIGHT = 841.89;

  it('reserves the header and footer bands so content cannot collide', () => {
    expect(LETTERHEAD_METRICS.paddingTop).toBeGreaterThan(LETTERHEAD_METRICS.headerBottom);
    // The content box bottom = 841.89 − 112 = 729.89, which is above the footer
    // band top (742). There is a 12 pt gutter between them.
    const contentBottom = A4_HEIGHT - LETTERHEAD_METRICS.paddingBottom;
    expect(contentBottom).toBeLessThan(LETTERHEAD_METRICS.footerTop);
    expect(LETTERHEAD_METRICS.footerTop - contentBottom).toBeGreaterThanOrEqual(10);
  });

  it('paginates a 55-row table onto more than one page', async () => {
    registerPdfFonts();
    const rows = Array.from({ length: 55 }, (_, i) => i + 1);

    const doc = (
      <Document>
        <PluckLetterheadPage docType="TEST REPORT" reference="TEST-001" date="01 Apr 2026">
          {rows.map((n) => (
            <View key={n} style={{ flexDirection: 'row', paddingVertical: 3, borderBottomWidth: 0.4, borderBottomColor: '#DDE3DA' }}>
              <Text style={{ fontFamily: 'Mono', fontSize: 9 }}>{`Row ${n} · 44,000.00 KG`}</Text>
            </View>
          ))}
        </PluckLetterheadPage>
      </Document>
    );

    const buf = await renderToBuffer(doc);
    const text = buf.toString('latin1');
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    // A multi-page document carries more than one page object and a /Count > 1.
    const countMatch = text.match(/\/Count\s+(\d+)/);
    expect(countMatch).not.toBeNull();
    expect(Number(countMatch![1])).toBeGreaterThan(1);
  }, 20000);
});
