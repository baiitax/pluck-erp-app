import { describe, expect, it, vi } from 'vitest';

// The engines behind the control center import the Prisma client at module
// scope; this suite never touches a database, so the client is stubbed out.
vi.mock('@/lib/db', () => ({ db: {} }));

import { exceptionHref, severityBand } from '@/lib/queries/control-center';

describe('control center — exception routing', () => {
  it('sends a PO-level dispatch exception to the purchase order, not the dispatch list', () => {
    // DISPATCH_REVENUE_MISMATCH and DISPATCH_PO_UNLINKED carry a PURCHASE ORDER
    // id. The generic /DISPATCH/ rule matches first and would put a PO id on
    // /logistics/dispatches?dispatch=…, which cannot resolve it.
    expect(exceptionHref('DISPATCH_REVENUE_MISMATCH', 'po-123')).toBe('/sales/purchase-orders?po=po-123');
    expect(exceptionHref('DISPATCH_PO_UNLINKED', 'po-456')).toBe('/sales/purchase-orders?po=po-456');
  });

  it('deep-links a dispatch-level exception to the dispatch record', () => {
    expect(exceptionHref('DISPATCH_EXCEEDS_CLEAN', 'dsp-9')).toBe('/logistics/dispatches?dispatch=dsp-9');
  });

  it('deep-links a reconciliation exception by its reference', () => {
    expect(exceptionHref('BOOKS_RESET', 'REC-261031-CLOSE-02')).toBe('/inventory/reconciliation?ref=REC-261031-CLOSE-02');
  });

  it('falls back to the module landing page when no record is named', () => {
    expect(exceptionHref('DISPATCH_PO_UNLINKED')).toBe('/logistics/dispatches');
    expect(exceptionHref('STALE_CLOSING_FX')).toBe('/treasury/fx-rates');
  });

  it('never returns something that is not the module route for an unknown code', () => {
    expect(exceptionHref('SOMETHING_NEW')).toBe('/');
  });
});

describe('control center — severity banding', () => {
  it('maps CRITICAL and HIGH to DANGER, MEDIUM to WARNING, the rest to INFO', () => {
    expect(severityBand('CRITICAL')).toBe('DANGER');
    expect(severityBand('HIGH')).toBe('DANGER');
    expect(severityBand('MEDIUM')).toBe('WARNING');
    expect(severityBand('LOW')).toBe('INFO');
  });
});
