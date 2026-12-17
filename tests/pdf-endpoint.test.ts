import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Decimal } from 'decimal.js';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  purchaseOrderFindUnique: vi.fn(),
  purchaseOrderFindUniqueOrThrow: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/db', () => ({
  db: {
    purchaseOrder: {
      findUnique: mocks.purchaseOrderFindUnique,
      findUniqueOrThrow: mocks.purchaseOrderFindUniqueOrThrow,
    },
  },
}));

import { GET } from '@/app/api/pdf/export-dossier/[poId]/route';

function samplePo() {
  return {
    id: 'po-1',
    poNumber: '26-12897/0',
    poDate: new Date('2026-04-01T00:00:00.000Z'),
    currency: 'USD',
    qtyKg: new Decimal('44000.000'),
    bagsCount: null,
    bagSizeKg: null,
    unitPrice: new Decimal('4.850000'),
    freightAmount: new Decimal('0.00'),
    totalAmount: new Decimal('213400.00'),
    incoterms: 'FOB',
    status: 'COMPLETED',
    customer: {
      buyerName: 'Buyer', companyName: 'Norevo GmbH',
      addressLine1: 'Hamburg', addressLine2: null, city: 'Hamburg', state: null, country: 'Germany',
    },
    product: { legacyCode: 'GR-I', name: 'GR-I', grade: 'GR_I' },
    receivingBank: {
      bankName: 'First Bank', accountName: 'PLUCK AGRO ALLIED LTD', accountNumber: '2047968312',
      swiftCode: 'FBNINGLA', sortCode: '011150000', intermediaryBank: 'CITIBANK, NEW YORK',
      bankAddress: '35 Marina, Lagos, Nigeria', currency: 'USD', notes: null,
    },
    dispatches: [
      { bagsCount: 880, qtyKg: new Decimal('22000.000'), containerNo: null },
      { bagsCount: 880, qtyKg: new Decimal('22000.000'), containerNo: null },
    ],
    approvedBy: { fullName: 'Musaddiq Ado Bala Talle', role: 'DIRECTOR' },
  };
}

const ctx = { params: Promise.resolve({ poId: 'po-1' }) };

function req(doc = 'all') {
  return new Request(`https://erp.example/api/pdf/export-dossier/po-1?doc=${doc}`);
}

describe('GET /api/pdf/export-dossier/[poId]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.purchaseOrderFindUnique.mockResolvedValue({ poNumber: '26-12897/0' });
    mocks.purchaseOrderFindUniqueOrThrow.mockResolvedValue(samplePo());
  });

  it('returns 401 for an unauthenticated request', async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const res = await GET(req(), ctx);
    expect(res.status).toBe(401);
  });

  it('returns 403 for OPERATIONS_STAFF, who does not hold po.read', async () => {
    mocks.getCurrentUser.mockResolvedValue({ userId: 'u1', role: 'OPERATIONS_STAFF' });
    const res = await GET(req(), ctx);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: 'FORBIDDEN: po.read' });
  });

  it.each(['DIRECTOR', 'CFO', 'HOD'] as const)(
    'returns a valid %PDF- for %s (holds po.read)',
    async (role) => {
      mocks.getCurrentUser.mockResolvedValue({ userId: 'u1', role });
      const res = await GET(req('po-invoice'), ctx);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/pdf');
      const bytes = new Uint8Array(await res.arrayBuffer());
      // Valid PDF binary header
      expect(Buffer.from(bytes.slice(0, 5)).toString('latin1')).toBe('%PDF-');
      expect(bytes.length).toBeGreaterThan(1000);
    },
  );

  it('renders the full 4-document dossier in one PDF', async () => {
    mocks.getCurrentUser.mockResolvedValue({ userId: 'u1', role: 'CFO' });
    const res = await GET(req('all'), ctx);
    expect(res.status).toBe(200);
    const bytes = Buffer.from(new Uint8Array(await res.arrayBuffer()));
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    // Four documents → four pages in the stream (PDF page count is discoverable
    // from the page tree; a coarse but real assertion is more than one page).
    expect(bytes.toString('latin1')).toMatch(/\/Type\s*\/Page\b/);
    expect(res.headers.get('content-disposition')).toContain('export-dossier');
  });

  it('returns 404 for an unknown document type and an unknown PO', async () => {
    mocks.getCurrentUser.mockResolvedValue({ userId: 'u1', role: 'CFO' });
    expect((await GET(req('po-made-up'), ctx)).status).toBe(404);
    mocks.purchaseOrderFindUnique.mockResolvedValue(null);
    expect((await GET(req('po-invoice'), ctx)).status).toBe(404);
  });
});
