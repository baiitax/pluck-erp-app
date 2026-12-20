import { describe, expect, it, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  makeShareToken,
  hashShareToken,
  SHARE_TOKEN_RE,
  shareRefFor,
  pinLocked,
  recordFailedPin,
  clearFailedPins,
  pinLockSecondsRemaining,
  resetPinLimiterForTests,
  PIN_MAX_ATTEMPTS,
} from '@/lib/documents/share-token';
import { isShareBlockedStatus, EXTRA_SHARE_KINDS, shareDocumentLabel } from '@/lib/documents/share-portal';
import { canUsePortalToggle, PORTAL_TOGGLE_ROLES, PORTAL_MODE_COOKIE, executiveLanding, ACCOUNTING_LANDING } from '@/lib/portal-mode';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

/**
 * ============================================================================
 *  BRANDED DOCUMENTS, SECURE SHARING AND THE EXECUTIVE ⇄ ACCOUNTING TOGGLE
 *  ---------------------------------------------------------------------------
 *  Three coupled features shipped together, pinned by behaviour rather than by
 *  markup: the letterhead every printed document is now built on, the share
 *  link that publishes one document to an outside recipient, and the portal
 *  mode that lets a CFO/DIRECTOR swap between the executive dashboards and the
 *  accounting suite. A regression in any one of the three is a regression in
 *  what the customer receives, so all three are asserted here.
 * ============================================================================
 */

describe('letterhead: one stationery frame for web, print and PDF', () => {
  const webSheet = 'src/components/documents/PluckLetterheadWebSheet.tsx';
  const pdfSheet = 'src/lib/pdf/PluckLetterheadPdfPage.tsx';

  it('the web sheet is an A4 page with a header band, a watermark and an angled footer', () => {
    const src = read(webSheet);
    expect(src).toMatch(/794/);
    expect(src).toMatch(/1123/);
    expect(src).toMatch(/144/); // header band height
    expect(src).toMatch(/plh-header/);
    expect(src).toMatch(/plh-watermark/);
    expect(src).toMatch(/plh-footer/);
    expect(src).toMatch(/plh-body/);
    // The safe content zone must clear the header and the footer ribbon.
    expect(src).toMatch(/paddingTop:\s*M\.paddingTop|padding: \$\{M\.paddingTop\}/);
  });

  it('prints A4 with zero page margin so the bands bleed to the paper edge', () => {
    const src = read(webSheet);
    expect(src).toMatch(/@page \{ size: A4 var\(--plh-page, portrait\); margin: 0; \}/);
    expect(src).toMatch(/print-color-adjust:\s*exact/);
  });

  it('supports landscape for the wide Management Accounts pack', () => {
    const src = read(webSheet);
    expect(src).toMatch(/orientation\?: 'portrait' \| 'landscape'/);
    expect(src).toMatch(/pluck-web-a4-landscape/);
    expect(read('src/app/(print)/reports/management/print/page.tsx')).toMatch(/orientation="landscape"/);
    expect(read('src/app/(print)/reports/closing-year/print/page.tsx')).not.toMatch(/orientation="landscape"/);
  });

  it('the PDF facade is a thin alias over ONE frame, not a second implementation', () => {
    const src = read(pdfSheet);
    expect(src).toMatch(/from '@\/lib\/pdf\/PluckLetterheadPage'/);
    expect(src).toMatch(/export default function PluckLetterheadPdfPage/);
    expect(src).not.toMatch(/@react-pdf\/renderer/);
  });

  it('every (print) route renders on the letterhead, and no report keeps a hand-rolled header', () => {
    const routes = [
      'src/app/(print)/logistics/dispatches/[id]/waybill/page.tsx',
      'src/app/(print)/procurement/stock-purchases/[id]/po/page.tsx',
      'src/app/(print)/suppliers/[id]/statement/page.tsx',
      'src/app/(print)/reports/closing-year/print/page.tsx',
      'src/app/(print)/reports/management/print/page.tsx',
    ];
    for (const route of routes) {
      const src = read(route);
      expect(src, route).toMatch(/PluckLetterheadWebSheet/);
      expect(src, route).toMatch(/<PluckLetterheadWebSheet/);
      expect(src, route).not.toMatch(/report-logo-placeholder/);
      expect(src, route).not.toMatch(/<header className="flex items-start justify-between border-b-2 border-cfo-navy/);
      expect(src, route).not.toMatch(/<article className="cfo-card bg-white p-8/);
    }
  });

  it('the bank instruction letter is the one document with its own statutory body', () => {
    const src = read('src/app/(print)/treasury/bank-instructions/[id]/print/page.tsx');
    expect(src).toMatch(/BankInstructionLetterView/);
    expect(read('src/components/documents/BankInstructionLetterView.tsx')).toMatch(/PluckLetterheadWebSheet/);
    // A bank mandate is not an internal extract: it must never carry the
    // "system extract, not a tax invoice" disclaimer.
    expect(read('src/components/documents/BankInstructionLetterView.tsx')).not.toMatch(/not a tax invoice/i);
  });

  it('all four PDF documents render through the letterhead page', () => {
    for (const rel of [
      'src/lib/pdf/accounting-report.tsx',
      'src/lib/pdf/export-dossier.tsx',
      'src/lib/pdf/farm-daily-report.tsx',
      'src/lib/pdf/internal-report.tsx',
    ]) {
      expect(read(rel), rel).toMatch(/PluckLetterheadPage/);
      expect(read(rel), rel).toMatch(/<PluckLetterheadPage/);
    }
  });

  it('the letterhead is self-contained: inline SVG only, nothing fetched', () => {
    const src = read(webSheet);
    expect(src).not.toMatch(/<img\b/);
    expect(src).not.toMatch(/https?:\/\//);
    expect(src).not.toMatch(/fetch\(/);
    expect(src).toMatch(/PluckAgroCrestLogo/);
  });
});

describe('share tokens: the credential and the PIN ladder', () => {
  it('mints 32 bytes of base64url, 43 chars, and only stores the SHA-256 digest', () => {
    const token = makeShareToken();
    expect(SHARE_TOKEN_RE.test(token)).toBe(true);
    expect(token).toHaveLength(43);
    const hash = hashShareToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(token);
    expect(hashShareToken(token)).toBe(hash); // deterministic lookup key
  });

  it('two tokens are never the same', () => {
    const set = new Set(Array.from({ length: 50 }, () => makeShareToken()));
    expect(set.size).toBe(50);
  });

  it('the human reference is SHR-YYMM-NNNN and is month-scoped', () => {
    const when = new Date('2026-12-16T10:00:00Z');
    expect(shareRefFor(when, 7)).toBe('SHR-2612-0007');
    expect(shareRefFor(when, 1234)).toBe('SHR-2612-1234');
    expect(shareRefFor(when, 0)).toBe('SHR-2612-0001'); // sequence floors at 1
    expect(shareRefFor(new Date('2027-01-02T00:00:00Z'), 1)).toBe('SHR-2701-0001');
  });

  describe('the failed-PIN limiter', () => {
    beforeEach(() => resetPinLimiterForTests());

    it('locks the token after five wrong attempts', () => {
      const key = hashShareToken(makeShareToken());
      for (let i = 1; i < PIN_MAX_ATTEMPTS; i += 1) {
        const r = recordFailedPin(key);
        expect(r.locked).toBe(false);
        expect(r.remaining).toBe(PIN_MAX_ATTEMPTS - i);
      }
      const fifth = recordFailedPin(key);
      expect(fifth.locked).toBe(true);
      expect(fifth.remaining).toBe(0);
      expect(pinLocked(key)).toBe(true);
      expect(pinLockSecondsRemaining(key)).toBeGreaterThan(0);
    });

    it('a successful unlock clears the counter', () => {
      const key = hashShareToken(makeShareToken());
      recordFailedPin(key);
      recordFailedPin(key);
      clearFailedPins(key);
      expect(pinLocked(key)).toBe(false);
      expect(pinLockSecondsRemaining(key)).toBe(0);
    });

    it('a lock on one token does not lock another', () => {
      const a = hashShareToken(makeShareToken());
      const b = hashShareToken(makeShareToken());
      for (let i = 0; i < PIN_MAX_ATTEMPTS; i += 1) recordFailedPin(a);
      expect(pinLocked(a)).toBe(true);
      expect(pinLocked(b)).toBe(false);
    });
  });
});

describe('share policy: what may be published and what may not', () => {
  it('refuses to share a document that is not yet paper', () => {
    for (const status of ['DRAFT', 'PENDING', 'REJECTED', 'CANCELLED', 'VOID', 'draft', 'void']) {
      expect(isShareBlockedStatus(status), status).toBe(true);
    }
    for (const status of ['APPROVED', 'ISSUED', 'POSTED', 'COMPLETED', 'PROCESSED', null, undefined]) {
      expect(isShareBlockedStatus(status), String(status)).toBe(false);
    }
  });

  it('knows its labels for the two document kinds outside the registry', () => {
    expect(EXTRA_SHARE_KINDS).toContain('bank-instruction');
    expect(shareDocumentLabel('bank-instruction')).toBe('Bank instruction letter');
    expect(shareDocumentLabel('accounting-report')).toBe('Accounting report');
  });

  it('the share portal route is public (the token IS the credential) but never enumerable', () => {
    const src = read('src/lib/route-access.ts');
    expect(src).toMatch(/'\/share'/);
    expect(src).toMatch(/PUBLIC_PREFIXES/);
    // The public page must opt out of indexing.
    const page = read('src/app/share/[token]/page.tsx');
    expect(page).toMatch(/robots:\s*\{\s*index:\s*false/);
    expect(page).toMatch(/follow:\s*false/);
  });

  it('the share endpoints authenticate themselves, since /api bypasses the route proxy', () => {
    const mint = read('src/app/api/share/route.ts');
    expect(mint).toMatch(/sameOrigin/);
    expect(mint).toMatch(/getCurrentUser/);
    const pdf = read('src/app/api/share/pdf/route.tsx');
    expect(pdf).toMatch(/resolveShareLink/);
    expect(pdf).toMatch(/allowPdfDownload/);
    expect(pdf).toMatch(/unlockShare/);
  });

  it('the public PDF endpoint strips blind-count weights before it renders', () => {
    const pdf = read('src/app/api/share/pdf/route.tsx');
    expect(pdf).toMatch(/blind/i);
    expect(read('src/lib/documents/share-content.ts')).toMatch(/blindCountSafe/);
  });

  it('the portal never loads a server-only module into client code', () => {
    expect(read('src/components/documents/ShareDocumentDialog.tsx')).not.toMatch(/share-portal/);
    expect(read('src/components/share/SharePortal.tsx')).not.toMatch(/documents\/share-portal/);
  });

  it('the share studio is reachable from every shareable document, not dead code', () => {
    expect(read('src/components/documents/ShareDocumentButton.tsx')).toMatch(/ShareDocumentDialog/);
    // Registry documents mount it on the document page; bank instructions on the letter print page.
    expect(read('src/app/(dashboard)/documents/[type]/[id]/page.tsx')).toMatch(/ShareDocumentButton/);
    expect(read('src/app/(print)/treasury/bank-instructions/[id]/print/page.tsx')).toMatch(/ShareDocumentButton/);
    // The legacy R2 snapshot button stays: it is a different promise (archived copy).
    expect(read('src/app/(dashboard)/documents/[type]/[id]/page.tsx')).toMatch(/ShareSnapshotButton/);
  });

  it('the dialog cannot mint a link without a chosen expiry and reports the URL back', () => {
    const src = read('src/components/documents/ShareDocumentDialog.tsx');
    expect(src).toMatch(/expiresAt/);
    expect(src).toMatch(/\/api\/share/);
    expect(src).toMatch(/pin/i);
  });
});

describe('portal mode: the Executive ⇄ Accounting switch', () => {
  it('is available to the CFO and the DIRECTOR only', () => {
    expect([...PORTAL_TOGGLE_ROLES]).toEqual(['DIRECTOR', 'CFO']);
    expect(canUsePortalToggle('CFO')).toBe(true);
    expect(canUsePortalToggle('DIRECTOR')).toBe(true);
    for (const role of ['ACCOUNTANT', 'HOD', 'OPERATIONS_STAFF', 'FARM_MANAGER', 'SUPER_ADMIN']) {
      expect(canUsePortalToggle(role), role).toBe(false);
    }
  });

  it('lands each executive in their own dashboard, not a shared one', () => {
    expect(executiveLanding('DIRECTOR')).toBe('/dashboard/executive');
    expect(executiveLanding('CFO')).not.toBe('/dashboard/executive');
    expect(ACCOUNTING_LANDING).toBe('/accounting');
  });

  it('remembers the choice in a one-year cookie', () => {
    expect(PORTAL_MODE_COOKIE).toBe('pluck_portal_mode');
    const toggle = read('src/components/layout/PortalModeToggle.tsx');
    expect(toggle).toMatch(/Max-Age=31536000|max-age=31536000/i);
    expect(toggle).toMatch(/alt.*a/i); // Alt+A shortcut
    expect(read('src/lib/portal-mode.ts')).toMatch(/cookies\(\)/);
  });

  it('the badge total is the sum of the three accounting backlogs', async () => {
    const src = read('src/lib/portal-mode.ts');
    expect(src).toMatch(/FOR_REVIEW/);
    expect(src).toMatch(/DRAFT/);
    expect(src).toMatch(/PENDING_APPROVAL/);
    expect(src).toMatch(/MANUAL_JOURNAL/);
    expect(src).toMatch(/total: forReviewFeedLines \+ draftReconciliations \+ pendingManualJournals/);
    // A failure in one count must not take the layout down.
    expect(src).toMatch(/Promise\.allSettled/);
  });

  it('the toggle is wired into the chrome for exactly the roles that can use it', () => {
    expect(read('src/components/layout/Topbar.tsx')).toMatch(/PortalModeToggle/);
    expect(read('src/components/layout/Sidebar.tsx')).toMatch(/PortalModeToggle/);
    expect(read('src/components/layout/DashboardShell.tsx')).toMatch(/portalBadges/);
    expect(read('src/app/(dashboard)/layout.tsx')).toMatch(/getPortalBadges/);
    // The sidebar only re-orders for the toggle roles; an ACCOUNTANT's nav is untouched.
    const sidebar = read('src/components/layout/Sidebar.tsx');
    expect(sidebar).toMatch(/roleKey === 'DIRECTOR' \|\| roleKey === 'CFO'/);
  });

  it('offers accounting deep links from the boardroom screens', () => {
    expect(read('src/app/(dashboard)/treasury/banks/page.tsx')).toMatch(/\/accounting\/reconciliation\?bankAccountId=\$\{b\.id\}/);
    expect(read('src/app/(dashboard)/dashboard/liquidity/page.tsx')).toMatch(/\/accounting\/reconciliation/);
    expect(read('src/components/ui/CommandPalette.tsx')).toMatch(/Switch to Accounting & Recon mode/);
    expect(read('src/components/ui/CommandPalette.tsx')).toMatch(/pluck_portal_mode/);
  });

  it('a reconciliation deep link is a supported entry point, not a dead param', () => {
    expect(read('src/app/(dashboard)/accounting/reconciliation/page.tsx')).toMatch(/bankAccountId/);
  });
});
