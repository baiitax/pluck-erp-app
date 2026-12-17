import path from 'node:path';

import { Font } from '@react-pdf/renderer';

let registered = false;

/**
 * Register the two brand faces with the PDF renderer, once per process.
 *
 * The .ttf files live in `src/lib/pdf/fonts/` and are traced into the standalone
 * output by `outputFileTracingIncludes` in next.config.ts — without that, the
 * files are missing from the production bundle and every PDF throws at runtime
 * (while working fine in dev).
 *
 * `Font.register` is global singleton state in @react-pdf, so calling it twice
 * is unnecessary; the `registered` guard keeps it to one call.
 */
export function registerPdfFonts(): void {
  if (registered) return;
  const dir = path.join(process.cwd(), 'src', 'lib', 'pdf', 'fonts');

  Font.register({
    family: 'Jakarta',
    fonts: [
      { src: path.join(dir, 'PlusJakartaSans-Regular.ttf'), fontWeight: 400 },
      { src: path.join(dir, 'PlusJakartaSans-SemiBold.ttf'), fontWeight: 600 },
      { src: path.join(dir, 'PlusJakartaSans-Bold.ttf'), fontWeight: 700 },
    ],
  });

  Font.register({
    family: 'Mono',
    fonts: [
      { src: path.join(dir, 'JetBrainsMono-Regular.ttf'), fontWeight: 400 },
      { src: path.join(dir, 'JetBrainsMono-Medium.ttf'), fontWeight: 500 },
      { src: path.join(dir, 'JetBrainsMono-Bold.ttf'), fontWeight: 700 },
    ],
  });

  // Hyphenation is off: document references, SWIFT codes and figures must never
  // be split across lines mid-token.
  Font.registerHyphenationCallback((word) => [word]);

  registered = true;
}

export const PDF_FONT_SANS = 'Jakarta';
export const PDF_FONT_MONO = 'Mono';

/**
 * Mono first, sans as glyph fallback.
 *
 * JetBrains Mono ships without U+20A6 (₦), so a Naira figure set in the mono
 * face renders as a missing-glyph box. @react-pdf resolves an array of family
 * names per glyph, so pairing Mono with Jakarta keeps the tabular figures and
 * lets Plus Jakarta Sans supply the currency sign. Every style that can hold a
 * currency amount uses this stack.
 */
export const PDF_FONT_MONO_STACK: string[] = [PDF_FONT_MONO, PDF_FONT_SANS];
