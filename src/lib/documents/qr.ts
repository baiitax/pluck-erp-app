import QRCode from 'qrcode';

import { EXPORT_CONTACT_EMAIL } from '@/lib/documents/export-sheet';

/**
 * The contact QR printed on the export letterhead. Encodes the company's
 * export contact address — the same string that is printed as text in the
 * footer, so the code and the line can never disagree.
 *
 * Returns a data: URL so the sheet needs no network when printed or archived.
 * Cached per process: the image never changes, and a document render should
 * not re-encode the same matrix on every request.
 */
let cached: Promise<string> | null = null;

export function contactQrDataUrl(): Promise<string> {
  if (!cached) {
    cached = QRCode.toDataURL(EXPORT_CONTACT_EMAIL, { margin: 0, width: 232, errorCorrectionLevel: 'M', color: { dark: '#2E451B', light: '#FFFFFF' } }).catch(() => '');
  }
  return cached;
}
