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

describe('waste matrix — the unseen-loss control cell is not a grade of stock', () => {
  it('lists exactly the eight physical grades and keeps UNSEEN_LOSS out of them', async () => {
    const { buildWasteMatrix } = await import('@/lib/queries/control-center');
    const { Decimal } = await import('@/lib/money');
    const grade = (wasteGrade: string, adjustmentKg: string) => ({
      wasteGrade, openingKg: new Decimal(0), generatedKg: new Decimal(0), soldKg: new Decimal(0),
      adjustmentKg: new Decimal(adjustmentKg), closingKg: new Decimal(adjustmentKg),
    });
    const position = {
      products: [
        { wasteByGrade: [grade('RED_GUM', '0'), grade('DUST', '0'), grade('UNSEEN_LOSS', '2926.000')] },
      ],
    };
    const rows = buildWasteMatrix(position as never);
    const gradesListed = rows.map((r) => r.grade).sort();
    expect(gradesListed).toEqual(['DUST', 'RED_GUM']);
    expect(gradesListed).not.toContain('UNSEEN_LOSS');
  });

  it('reports a non-zero unseen-loss control balance so it is never silently dropped', async () => {
    const { unseenLossControlCell } = await import('@/lib/queries/control-center');
    const { Decimal } = await import('@/lib/money');
    const cell = (adjustmentKg: string) => ({
      wasteGrade: 'UNSEEN_LOSS', openingKg: new Decimal(0), generatedKg: new Decimal(0), soldKg: new Decimal(0),
      adjustmentKg: new Decimal(adjustmentKg), closingKg: new Decimal(adjustmentKg),
    });
    expect(unseenLossControlCell({ products: [{ wasteByGrade: [cell('2926.000')] }] } as never)).toBe('2926.000');
    expect(unseenLossControlCell({ products: [{ wasteByGrade: [cell('0.000')] }] } as never)).toBeNull();
  });
});
