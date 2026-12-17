import { Image, Text, View, StyleSheet } from '@react-pdf/renderer';

import { BRAND_COLORS as C, LEGAL_ENTITY_NAME } from '@/lib/brand';
import { PDF_FONT_MONO, PDF_FONT_SANS } from '@/lib/pdf/fonts';

const S = StyleSheet.create({
  wrap: { marginTop: 18, width: 250 },
  forLine: { fontFamily: PDF_FONT_SANS, fontSize: 6.6, fontWeight: 700, letterSpacing: 0.6, color: C.forest800, marginBottom: 26 },
  rule: { borderTopWidth: 0.75, borderTopColor: C.forest800, width: 210, marginBottom: 3 },
  name: { fontFamily: PDF_FONT_SANS, fontSize: 8.6, fontWeight: 700, color: '#111827' },
  title: { fontFamily: PDF_FONT_SANS, fontSize: 7.6, color: '#4B5563', marginTop: 1 },
  stamp: { fontFamily: PDF_FONT_MONO, fontSize: 5.8, color: '#8A948A', marginTop: 5, letterSpacing: 0.2 },
});

export interface AuthorizedSignatoryBlockProps {
  name: string;
  /** e.g. "Managing Director" or "Managing Director / Authorized Signatory". */
  title: string;
  /**
   * A `data:` URL or absolute path for the signatory's on-file signature image.
   *
   * Optional on purpose: the company has not published a signature asset yet, so
   * the caller passes one only when it actually exists. When it is absent the
   * block prints a plain wet-signature line, which is the correct fallback — a
   * document is never left claiming an image that is not there.
   */
  signatureImage?: string | null;
  /**
   * True only on an APPROVED / COMPLETED / POSTED official document. A pending
   * or draft document always shows the wet-signature line.
   */
  isApproved?: boolean;
  /** Verification metadata printed in the compact stamp below the title. */
  verification?: string;
}

/**
 * `FOR: PLUCK AGRO ALLIED LIMITED` plus either the on-file signature (when one
 * is supplied and the document is approved) or a wet-signature line, the
 * signatory's name and title, and a compact verification stamp built from the
 * ledger reference the document carries.
 */
export default function AuthorizedSignatoryBlock({
  name,
  title,
  signatureImage,
  isApproved = false,
  verification,
}: AuthorizedSignatoryBlockProps) {
  const showImage = isApproved && Boolean(signatureImage);
  return (
    <View style={S.wrap} wrap={false}>
      <Text style={S.forLine}>FOR: {LEGAL_ENTITY_NAME}</Text>
      {showImage ? (
        <Image src={signatureImage as string} style={{ width: 120, height: 46, marginBottom: -40 }} />
      ) : (
        <View style={{ height: 30 }} />
      )}
      <View style={S.rule} />
      <Text style={S.name}>{name}</Text>
      <Text style={S.title}>{title}</Text>
      {verification && <Text style={S.stamp}>{verification}</Text>}
    </View>
  );
}
