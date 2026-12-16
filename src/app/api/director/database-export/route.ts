import { getCurrentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { isExportDataset, toCsv, type ExportDataset } from '@/lib/database-export-format';
import type { Prisma } from '@/generated/prisma/client';
import { sameOrigin } from '@/lib/request-origin';
import { checkPublicPrivileges } from '@/lib/db-privilege-probe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_ROWS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;

async function loadDataset(tx: Prisma.TransactionClient, dataset: ExportDataset): Promise<unknown[]> {
  const options = { take: MAX_ROWS + 1, orderBy: { id: 'asc' as const } };
  switch (dataset) {
    case 'products': return tx.product.findMany(options);
    case 'suppliers': return tx.supplier.findMany(options);
    case 'customers': return tx.customer.findMany(options);
    case 'stockPurchases': return tx.stockPurchase.findMany(options);
    case 'purchaseOrders': return tx.purchaseOrder.findMany(options);
    case 'expenses': return tx.expense.findMany(options);
    case 'payables': return tx.corporatePayable.findMany(options);
  }
}


export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return new Response('Invalid request origin.', { status: 403 });
  const user = await getCurrentUser();
  if (!user) return new Response('Authentication required.', { status: 401 });
  if (user.role !== 'DIRECTOR' || user.mustChangePassword) return new Response('Access denied.', { status: 403 });
  // FAIL CLOSED — a full-table export is the most damaging dump available; it
  // must not run while the database is standing open to the anon role.
  const privileges = await checkPublicPrivileges();
  if (!privileges.anonLockedDown || privileges.viewsExposed) {
    return new Response('Database privileges are not locked down. Apply migration 0008 before exporting.', { status: 503 });
  }
  const form = await request.formData();
  const dataset = String(form.get('dataset') ?? '');
  const format = String(form.get('format') ?? '');
  if (!isExportDataset(dataset) || !['json', 'csv'].includes(format)) return new Response('Invalid export selection.', { status: 400 });

  try {
    const body = await db.$transaction(async (tx) => {
      const records = await loadDataset(tx, dataset);
      if (records.length > MAX_ROWS) throw new Error('EXPORT_TOO_LARGE');
      // Prisma Decimal serializes as a string. Dates serialize as ISO strings.
      const safeRows = JSON.parse(JSON.stringify(records)) as Record<string, unknown>[];
      const text = format === 'json'
        ? JSON.stringify({ dataset, exportedAt: new Date().toISOString(), rowCount: safeRows.length, rows: safeRows }, null, 2)
        : toCsv(safeRows);
      if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new Error('EXPORT_TOO_LARGE');
      await writeAudit(tx, {
        actorId: user.userId, actorRole: user.role, entityType: 'DATABASE_EXPORT', entityId: dataset,
        action: 'DATA_EXPORT_GENERATED', after: { dataset, format, rowCount: safeRows.length },
      });
      return text;
    }, { isolationLevel: 'RepeatableRead', timeout: 30_000 });
    return new Response(body, { headers: {
      'Content-Type': format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="pluck-${dataset}.${format}"`,
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    } });
  } catch (error) {
    if (error instanceof Error && error.message === 'EXPORT_TOO_LARGE') return new Response('Export exceeds the 10,000-row or 8 MB limit.', { status: 413 });
    return new Response('Export could not be generated. No download was issued.', { status: 500 });
  }
}
