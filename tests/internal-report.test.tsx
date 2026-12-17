import { beforeEach, describe, expect, it, vi } from 'vitest';

import { INTERNAL_DOC_TYPES, modelFromPayload } from '@/lib/pdf/reports';
import type { DocumentPayload } from '@/lib/documents/loaders';

/**
 * The internal reports (GRN, exit permit, waybill, daily log, supplier ledger,
 * payable ledger, investment report) are the ERP's own paper. They must render
 * on the same Pluck Agro stationery as the export dossier, and the endpoint
 * must be gated by the document's own permission — the same lock the HTML page
 * uses, so a role cannot export what it cannot open.
 */

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  loadDocument: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/documents/loaders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/documents/loaders')>();
  return { ...actual, loadDocument: mocks.loadDocument };
});

import { GET } from '@/app/api/pdf/report/[type]/[id]/route';
import { columnWidths } from '@/lib/pdf/internal-report';
import { PDF_FONT_MONO_STACK } from '@/lib/pdf/fonts';

/** Must match `internal-report.tsx`: content width = A4 minus letterhead gutters. */
const CONTENT_WIDTH = 595.28 - 48 - 48;

function samplePayload(overrides: Partial<DocumentPayload> = {}): DocumentPayload {
  return {
    type: 'grn',
    title: 'Goods received note',
    reference: 'GRN-2026-0001',
    subtitle: 'Mill intake — sesame, grade GR-I',
    meta: [
      { label: 'Date', value: '01 Apr 2026' },
      { label: 'Supplier', value: 'Kano Growers Co-op' },
    ],
    sections: [
      {
        title: 'Receipt',
        rows: [
          { label: 'Net weight', value: '44,000.00 KG', strong: true },
          { label: 'Bags', value: '1,760' },
        ],
      },
    ],
    table: {
      columns: [
        { key: 'description', header: 'Description' },
        { key: 'qty', header: 'Qty (KG)', num: true },
      ],
      rows: [
        { description: 'Sesame GR-I', qty: '22,000.00' },
        { description: 'Sesame GR-I', qty: '22,000.00' },
      ],
    },
    signatures: ['Weighbridge', 'Store keeper', 'Approved by'],
    ...overrides,
  } as DocumentPayload;
}

describe('internal report catalogue', () => {
  it('lists exactly the ten internal document types', () => {
    expect([...INTERNAL_DOC_TYPES].sort()).toEqual(
      ['daily-log', 'exit-permit', 'farm-gate-invoice-waybill', 'farm-house-financial-pack', 'flock-batch-lifecycle', 'grn', 'investment-report', 'payable-ledger', 'supplier-ledger', 'waybill'],
    );
  });

  it('excludes the four customer export sheets', () => {
    for (const exportType of ['po-invoice', 'po-packing-slip', 'po-terms', 'po-export-order']) {
      expect(INTERNAL_DOC_TYPES).not.toContain(exportType);
    }
  });
});

describe('modelFromPayload', () => {
  it('carries title, reference and a period taken from the date meta row', () => {
    const model = modelFromPayload(samplePayload());
    expect(model.title).toBe('Goods received note');
    expect(model.reference).toBe('GRN-2026-0001');
    expect(model.period).toBe('01 Apr 2026');
  });

  it('takes the date from the subtitle when no date meta row exists', () => {
    const model = modelFromPayload(
      samplePayload({
        meta: [{ label: 'Supplier', value: 'Kano Growers Co-op' }],
        subtitle: 'Mill intake · 01 Apr 2026',
      }),
    );
    expect(model.period).toBe('01 Apr 2026');
  });

  it('never echoes a sentence reference back as the date line', () => {
    const model = modelFromPayload(
      samplePayload({
        title: 'Payable ledger',
        reference: 'Live corporate obligations',
        meta: [{ label: 'Obligation', value: 'NGN 2,156,431,187.50' }],
        subtitle: '2 open obligation(s) · 20 on the register · 17/12/2026',
      }),
    );
    expect(model.period).toBe('17/12/2026');
    expect(model.period).not.toBe(model.reference);
  });

  it('leaves the date line empty when the payload carries no date at all', () => {
    const model = modelFromPayload(
      samplePayload({ reference: 'Live corporate obligations', meta: [], subtitle: 'No date here' }),
    );
    expect(model.period).toBe('');
  });

  it('keeps strong emphasis flags and section order', () => {
    const model = modelFromPayload(samplePayload());
    const section = model.sections[0]!;
    expect(section.title).toBe('Receipt');
    expect(section.rows[0]).toEqual({ label: 'Net weight', value: '44,000.00 KG', strong: true });
    expect(section.rows[1]!.strong).toBeUndefined();
  });

  it('normalises the table columns and numeric flags into plain strings', () => {
    const model = modelFromPayload(samplePayload());
    expect(model.table?.columns).toEqual([
      { key: 'description', header: 'Description', num: false },
      { key: 'qty', header: 'Qty (KG)', num: true },
    ]);
    expect(model.table?.rows).toHaveLength(2);
    expect(model.table?.rows[0]!.qty).toBe('22,000.00');
  });

  it('omits the table when the payload has none (sections-only documents)', () => {
    const model = modelFromPayload(samplePayload({ table: undefined }));
    expect(model.table).toBeUndefined();
  });

  it('passes the role signature labels through untouched', () => {
    const model = modelFromPayload(samplePayload());
    expect(model.signatures).toEqual(['Weighbridge', 'Store keeper', 'Approved by']);
  });

  it('handles a 60-row table without dropping or reordering rows', () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({
      description: `Line ${i + 1}`,
      qty: `${(i + 1) * 100}.00`,
    }));
    const model = modelFromPayload(
      samplePayload({ table: { columns: [{ key: 'description', header: 'Description' }, { key: 'qty', header: 'Qty (KG)', num: true }], rows } }),
    );
    expect(model.table?.rows).toHaveLength(60);
    expect(model.table?.rows[59]!.description).toBe('Line 60');
    expect(model.table?.rows[0]!.qty).toBe('100.00');
  });
});

/** 7-column Naira ledger, the layout that exposed the wrapping bugs. */
const LEDGER_COLUMNS = [
  { key: 'ref', header: 'Payable', num: false },
  { key: 'creditor', header: 'Creditor', num: false },
  { key: 'obligation', header: 'Obligation', num: true },
  { key: 'settled', header: 'Settled', num: true },
  { key: 'outstanding', header: 'Outstanding', num: true },
  { key: 'due', header: 'Due', num: false },
  { key: 'status', header: 'Status', num: false },
];
const LEDGER_ROWS = [
  {
    ref: 'Inv-2025-0002', creditor: 'Musaddiq Talle',
    obligation: '₦274,725,000.00', settled: '₦219,725,000.00', outstanding: '₦55,000,000.00',
    due: '31/12/2026', status: 'OUTSTANDING',
  },
  {
    ref: 'INV-260129-209', creditor: 'ASYAN AND FAMILY ENTERPRISES',
    obligation: '₦137,362,500.00', settled: '₦137,362,500.00', outstanding: '₦0.00',
    due: '30/03/2026', status: 'SETTLED',
  },
];

describe('internal report table layout', () => {
  it('never exceeds the printable content width', () => {
    const widths = columnWidths(LEDGER_COLUMNS, LEDGER_ROWS, CONTENT_WIDTH);
    const total = widths.reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(CONTENT_WIDTH + 0.5);
    expect(total).toBeGreaterThan(CONTENT_WIDTH - 8);
  });

  it('gives every money column enough room for its widest Naira figure', () => {
    const widths = columnWidths(LEDGER_COLUMNS, LEDGER_ROWS, CONTENT_WIDTH);
    LEDGER_COLUMNS.forEach((col, ci) => {
      if (!col.num) return;
      const widest = LEDGER_ROWS.reduce(
        (max, row) => (row[col.key as keyof typeof row].length > max.length ? row[col.key as keyof typeof row] : max),
        col.header,
      );
      // The Naira sign is served by the wider sans fallback (0.752em); every
      // other glyph in the mono face advances 0.6em, at 7.4pt, plus 10pt padding.
      const monoChars = widest.replace(/₦/g, '').length;
      const needed = (monoChars * 0.6 + (widest.includes('₦') ? 0.752 : 0)) * 7.4 + 10;
      expect(widths[ci]!).toBeGreaterThanOrEqual(needed + 1);
    });
  });

  it('gives the reference column room for an unbreakable INV- reference', () => {
    const widths = columnWidths(LEDGER_COLUMNS, LEDGER_ROWS, CONTENT_WIDTH);
    // No hyphenation: `INV-260129-209` must fit on one line in the first column.
    const ok = widths[0]! > 50;
    expect(ok).toBe(true);
  });

  it('keeps short tables from stretching a single column across the page', () => {
    const widths = columnWidths(
      [{ key: 'a', header: 'A', num: false }, { key: 'b', header: 'B', num: false }],
      [{ a: 'x', b: 'yy' }],
      CONTENT_WIDTH,
    );
    expect(widths[1]!).toBeGreaterThan(widths[0]!);
    expect(widths[0]! + widths[1]!).toBeCloseTo(CONTENT_WIDTH, 0);
  });

  it('scales down rather than overflowing when columns cannot all fit', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ key: `c${i}`, header: 'Long header', num: true }));
    const row = Object.fromEntries(many.map((c) => [c.key, '₦123,456,789.00']));
    const widths = columnWidths(many, [row], CONTENT_WIDTH);
    expect(widths.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(CONTENT_WIDTH + 0.5);
  });

  it('sets money cells in the mono stack with a sans fallback for the Naira sign', () => {
    // JetBrains Mono has no U+20A6. If the stack were reverted to the bare mono
    // family, every NGN figure would print a missing-glyph box (observed).
    expect(PDF_FONT_MONO_STACK).toEqual(['Mono', 'Jakarta']);
  });
});

describe('GET /api/pdf/report/[type]/[id]', () => {
  const params = (type: string, id: string) => ({ params: Promise.resolve({ type, id }) });

  beforeEach(() => {
    mocks.getCurrentUser.mockReset();
    mocks.loadDocument.mockReset();
    mocks.loadDocument.mockResolvedValue(samplePayload());
  });

  it('returns 401 without a session', async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const res = await GET(new Request('http://localhost/api/pdf/report/grn/1'), params('grn', '1'));
    expect(res.status).toBe(401);
    expect(mocks.loadDocument).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown document type', async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: 'u1', role: 'CFO' });
    const res = await GET(new Request('http://localhost/api/pdf/report/nope/1'), params('nope', '1'));
    expect(res.status).toBe(404);
  });

  it('returns 404 for a customer export sheet (those live on the dossier endpoint)', async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: 'u1', role: 'CFO' });
    const res = await GET(new Request('http://localhost/api/pdf/report/po-invoice/1'), params('po-invoice', '1'));
    expect(res.status).toBe(404);
    expect(mocks.loadDocument).not.toHaveBeenCalled();
  });

  it('returns 403 when the role lacks the document permission', async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: 'u2', role: 'OPERATIONS_STAFF' });
    // OPERATIONS_STAFF cannot read a payable ledger.
    const res = await GET(new Request('http://localhost/api/pdf/report/payable-ledger/1'), params('payable-ledger', '1'));
    expect(res.status).toBe(403);
    expect(mocks.loadDocument).not.toHaveBeenCalled();
  });

  it('streams a %PDF- for an authorized role', async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: 'u3', role: 'CFO' });
    const res = await GET(new Request('http://localhost/api/pdf/report/grn/GRN-1'), params('grn', 'GRN-1'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Content-Disposition')).toContain('grn-GRN-1.pdf');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    const text = Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString('latin1');
    expect(text).toBe('%PDF-');
  });

  it('sanitises a hostile id in the download filename', async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: 'u3', role: 'CFO' });
    const res = await GET(
      new Request('http://localhost/api/pdf/report/grn/x'),
      params('grn', encodeURIComponent('../../etc/passwd')),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toBe('inline; filename="grn-..-..-etc-passwd.pdf"');
  });

  it('returns 404 when the loader reports a missing row (P2025)', async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: 'u3', role: 'CFO' });
    mocks.loadDocument.mockRejectedValue(Object.assign(new Error('not found'), { code: 'P2025' }));
    const res = await GET(new Request('http://localhost/api/pdf/report/grn/missing'), params('grn', 'missing'));
    expect(res.status).toBe(404);
  });
});
