import type { ReactNode } from 'react';

import { Page, Path, Svg, Text, View, StyleSheet } from '@react-pdf/renderer';

import {
  A4,
  BRAND_COLORS as C,
  BRAND_CONTACT_EMAIL,
  BRAND_HUBS,
  LEGAL_ENTITY_NAME,
  LETTERHEAD_METRICS as M,
  PLUCK_MARK_PATH_DARK,
  PLUCK_MARK_PATH_GREEN,
  PLUCK_MARK_PATH_GREY,
  PLUCK_MARK_VIEWBOX,
} from '@/lib/brand';
import { PDF_FONT_MONO, PDF_FONT_MONO_STACK, PDF_FONT_SANS } from '@/lib/pdf/fonts';

/**
 * ============================================================================
 *  PLUCK LETTERHEAD PAGE — the one stationery frame every PDF prints on
 *  ---------------------------------------------------------------------------
 *  A4 portrait. The vector header occupies y = 0…108 pt, the vector footer band
 *  occupies y = 742…841.89 pt, and the content zone is padded to
 *  124 / 112 / 48 / 48 pt so a table that runs long paginates onto page 2
 *  instead of printing underneath the footer ribbon — the collision the old
 *  single-page HTML sheet had.
 *
 *  Every part of the frame is `fixed`, so React-PDF repeats it on every page
 *  while the page counter (`render={({pageNumber,totalPages}) => …}`) numbers
 *  them "Page X of Y".
 *
 *  The mark is the company's own artwork as traced vector paths
 *  (`src/lib/brand.ts`). The watermark is the same mark painted in the stationery
 *  tint rather than an opacity value, because react-pdf's SVG painter ignores
 *  `opacity` on a path.
 * ============================================================================
 */

const S = StyleSheet.create({
  page: {
    paddingTop: M.paddingTop,
    paddingBottom: M.paddingBottom,
    paddingLeft: M.paddingLeft,
    paddingRight: M.paddingRight,
    fontFamily: PDF_FONT_SANS,
    fontSize: 9.5,
    lineHeight: 1.35,
    color: '#111827',
    backgroundColor: '#FFFFFF',
  },
  landscapePage: {
    paddingTop: M.paddingTop,
    paddingBottom: M.paddingBottom,
    paddingLeft: M.paddingLeft,
    paddingRight: M.paddingRight,
    fontFamily: PDF_FONT_SANS,
    fontSize: 8.5,
    lineHeight: 1.3,
    color: '#111827',
    backgroundColor: '#FFFFFF',
  },
  header: { position: 'absolute', top: 0, left: 0 },
  watermark: { position: 'absolute', top: 300 },
  footer: { position: 'absolute', bottom: 0, left: 0 },
  footerRow: {
    position: 'absolute',
    bottom: 26,
    left: M.paddingLeft,
    right: M.paddingRight,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
  },
  footerText: { fontFamily: PDF_FONT_SANS, fontSize: 6.3, color: '#E8F3E2' },
  footerMeta: { fontFamily: PDF_FONT_MONO, fontSize: 6.3, color: '#E8F3E2', textAlign: 'right' },
});

/** The traced mark, at any width. `watermark` paints it in the stationery tint. */
export function PluckPdfMark({ width, watermark = false }: { width: number; watermark?: boolean }) {
  return (
    <Svg
      width={width}
      height={width * (PLUCK_MARK_VIEWBOX.height / PLUCK_MARK_VIEWBOX.width)}
      viewBox={`0 0 ${PLUCK_MARK_VIEWBOX.width} ${PLUCK_MARK_VIEWBOX.height}`}
    >
      <Path d={PLUCK_MARK_PATH_GREY} fill={watermark ? C.watermark : C.markGrey} fillRule="evenodd" />
      <Path d={PLUCK_MARK_PATH_DARK} fill={watermark ? C.watermark : C.forest800} fillRule="evenodd" />
      <Path d={PLUCK_MARK_PATH_GREEN} fill={watermark ? C.watermark : C.emerald600} fillRule="evenodd" />
    </Svg>
  );
}

export interface LetterheadPageProps {
  /** Document type shown in the header badge, e.g. "COMMERCIAL INVOICE". */
  docType: string;
  /** Document reference, printed under the badge in mono. */
  reference: string;
  /** Formatted date printed under the reference, e.g. "01 Apr 2026". */
  date: string;
  children: ReactNode;
  /** A4 portrait (default) or landscape for wide ledgers. */
  orientation?: 'portrait' | 'landscape';
}

/**
 * One A4 page on Pluck Agro stationery. Use as many as the content needs — the
 * page frame, header and footer repeat and the counter keeps them honest.
 */
export default function PluckLetterheadPage({
  docType,
  reference,
  date,
  children,
  orientation = 'portrait',
}: LetterheadPageProps) {
  const landscape = orientation === 'landscape';
  const pageW = landscape ? A4.height : A4.width;
  const pageH = landscape ? A4.width : A4.height;
  const headerH = 108;

  return (
    <Page size="A4" orientation={orientation} style={landscape ? S.landscapePage : S.page} wrap>
      {/* ---- Vector header band (y 0…108) -------------------------------- */}
      <View fixed style={S.header}>
        <View style={{ width: pageW, height: headerH }}>
          <Svg width={pageW} height={headerH} viewBox={`0 0 ${pageW} ${headerH}`}>
            {/* Forest olive field tapering to the left shoulder */}
            <Path
              d={`M0 0 L${pageW} 0 L${pageW} 74 C${pageW * 0.79} 98 ${pageW * 0.52} 102 ${pageW * 0.27} 86 C${pageW * 0.17} 80 ${pageW * 0.07} 76 0 82 Z`}
              fill={C.forest800}
            />
            {/* Agro emerald diagonal ribbon sweep */}
            <Path
              d={`M0 82 C${pageW * 0.07} 76 ${pageW * 0.17} 80 ${pageW * 0.27} 86 C${pageW * 0.52} 102 ${pageW * 0.79} 98 ${pageW} 74 L${pageW} 84 C${pageW * 0.79} 108 ${pageW * 0.52} 112 ${pageW * 0.27} 96 C${pageW * 0.17} 90 ${pageW * 0.07} 86 0 92 Z`}
              fill={C.emerald600}
            />
          </Svg>
        </View>

        {/* Lockup, left */}
        <View style={{ position: 'absolute', top: 20, left: M.paddingLeft, flexDirection: 'row', alignItems: 'center' }}>
          <PluckPdfMark width={62} />
          <View style={{ marginLeft: 8 }}>
            <Text style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: 0.5, color: '#FFFFFF' }}>{LEGAL_ENTITY_NAME}</Text>
            <Text style={{ fontSize: 5.8, color: '#CFE3C8', marginTop: 3, letterSpacing: 0.2 }}>{BRAND_HUBS[0]}</Text>
            <Text style={{ fontSize: 5.8, color: '#CFE3C8', marginTop: 1, letterSpacing: 0.2 }}>{BRAND_HUBS[1]}</Text>
          </View>
        </View>

        {/* Document badge, right */}
        <View style={{ position: 'absolute', top: 24, right: M.paddingRight, alignItems: 'flex-end' }}>
          <Text style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.6, color: '#FFFFFF' }}>{docType}</Text>
          <Text style={{ fontSize: 7.4, fontFamily: PDF_FONT_MONO, color: '#DCEBD4', marginTop: 3, maxWidth: 230, textAlign: 'right' }}>
            {reference}
          </Text>
          <Text style={{ fontSize: 7.4, fontFamily: PDF_FONT_MONO, color: '#DCEBD4', marginTop: 1 }}>{date}</Text>
        </View>
      </View>

      {/* ---- Botanical watermark (y 300…520 area) ------------------------- */}
      <View fixed style={[S.watermark, { left: (pageW - 300) / 2 }]}>
        <PluckPdfMark width={300} watermark />
      </View>

      {/* ---- Vector footer band (y 742…) --------------------------------- */}
      <View fixed style={S.footer}>
        <View style={{ width: pageW, height: 100 }}>
          <Svg width={pageW} height={100} viewBox={`0 0 ${pageW} 100`}>
            <Path
              d={`M0 100 L0 58 C${pageW * 0.25} 24 ${pageW * 0.55} 16 ${pageW * 0.79} 46 C${pageW * 0.87} 58 ${pageW * 0.94} 64 ${pageW} 58 L${pageW} 100 Z`}
              fill={C.forest800}
            />
            <Path
              d={`M0 58 C${pageW * 0.25} 24 ${pageW * 0.55} 16 ${pageW * 0.79} 46 C${pageW * 0.87} 58 ${pageW * 0.94} 64 ${pageW} 58 L${pageW} 48 C${pageW * 0.94} 54 ${pageW * 0.87} 48 ${pageW * 0.793} 36 C${pageW * 0.55} 6 ${pageW * 0.25} 14 0 48 Z`}
              fill={C.emerald400}
            />
          </Svg>
        </View>
        <View style={S.footerRow}>
          <Text style={S.footerText}>
            Pluck Agro Allied Limited · Official ERP Document · contact us at: {BRAND_CONTACT_EMAIL}
          </Text>
          <Text
            style={S.footerMeta}
            render={({ pageNumber, totalPages }) => `Document Ref: ${reference} · Page ${pageNumber} of ${totalPages}`}
          />
        </View>
      </View>

      {/* ---- Safe content zone ------------------------------------------- */}
      {children}
    </Page>
  );
}

/** Shared table styles for every PDF report and export sheet. */
export const pdfTable = StyleSheet.create({
  headRow: {
    flexDirection: 'row',
    backgroundColor: C.forest800,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
  headCell: {
    color: '#FFFFFF',
    fontFamily: PDF_FONT_SANS,
    fontSize: 6.6,
    fontWeight: 700,
    letterSpacing: 0.4,
    paddingVertical: 5,
    paddingHorizontal: 5,
  },
  bodyRow: { flexDirection: 'row', borderBottomWidth: 0.4, borderBottomColor: '#DDE3DA' },
  bodyRowAlt: { flexDirection: 'row', borderBottomWidth: 0.4, borderBottomColor: '#DDE3DA', backgroundColor: C.surfaceSubtle },
  bodyCell: { fontFamily: PDF_FONT_SANS, fontSize: 7.4, paddingVertical: 4, paddingHorizontal: 5, color: '#111827' },
  bodyCellNum: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.4, paddingVertical: 4, paddingHorizontal: 5, color: '#111827', textAlign: 'right' },
  totalRow: { flexDirection: 'row', backgroundColor: C.surfaceSubtle, borderTopWidth: 0.6, borderTopColor: C.forest800 },
  totalCell: { fontFamily: PDF_FONT_SANS, fontSize: 7.4, fontWeight: 700, paddingVertical: 5, paddingHorizontal: 5, color: C.forest800 },
  totalCellNum: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.4, fontWeight: 700, paddingVertical: 5, paddingHorizontal: 5, color: C.forest800, textAlign: 'right' },
});

/** Section heading used above blocks of tables and fields on PDF pages. */
export const pdfType = StyleSheet.create({
  sectionTitle: {
    fontFamily: PDF_FONT_SANS,
    fontSize: 7.5,
    fontWeight: 700,
    letterSpacing: 0.8,
    color: C.forest800,
    marginBottom: 4,
    textTransform: 'uppercase',
  },
  eyebrow: { fontFamily: PDF_FONT_SANS, fontSize: 6.2, fontWeight: 700, letterSpacing: 0.7, color: C.emerald600, textTransform: 'uppercase' },
  label: { fontFamily: PDF_FONT_SANS, fontSize: 6.4, fontWeight: 600, letterSpacing: 0.5, color: '#6B7280', textTransform: 'uppercase' },
  value: { fontFamily: PDF_FONT_SANS, fontSize: 8, color: '#111827', marginTop: 1 },
  valueMono: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 8, color: '#111827', marginTop: 1 },
  paragraph: { fontFamily: PDF_FONT_SANS, fontSize: 8.4, lineHeight: 1.5, color: '#1F2937' },
  muted: { fontFamily: PDF_FONT_SANS, fontSize: 7, color: '#6B7280' },
});
