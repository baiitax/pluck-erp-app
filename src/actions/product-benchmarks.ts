'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { db } from '@/lib/db';
import { requireActionSession } from '@/lib/session';
import { recordAuditLog } from '@/services/audit-service';

interface State { error?: string; ok?: boolean; message?: string }

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => {
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}, 'Enter a valid date.');
const input = z.object({
  productId: z.string().uuid(),
  priceId: z.union([z.literal(''), z.string().uuid()]),
  currency: z.enum(['NGN', 'USD']),
  pricePerKg: z.string().regex(/^\d{1,14}(\.\d{1,4})?$/, 'Enter a non-negative price with at most four decimal places.'),
  effectiveDate: date,
  sourceNote: z.string().trim().max(200),
  changeReason: z.string().trim().max(500),
}).refine((v) => !v.priceId || v.changeReason.length >= 5, { path: ['changeReason'], message: 'An explanation of at least five characters is required when editing a benchmark.' });

class BenchmarkError extends Error {}

export async function saveProductBenchmarkAction(_prev: State, form: FormData): Promise<State> {
  let session;
  // A write to the benchmark table must be gated by the write permission, not
  // the read permission (the action was previously reachable by any reader).
  try { session = await requireActionSession('master.write'); } catch { return { error: 'Authentication or password change required.' }; }
  if (session.role !== 'CFO' && session.role !== 'DIRECTOR') return { error: 'Only the CFO or Director may change benchmark prices.' };
  const parsed = input.safeParse({
    productId: form.get('productId'), priceId: form.get('priceId') || '', currency: form.get('currency'),
    pricePerKg: form.get('pricePerKg'), effectiveDate: form.get('effectiveDate'),
    sourceNote: form.get('sourceNote') || '', changeReason: form.get('changeReason') || '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const d = parsed.data;
  try {
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM public.products WHERE id = ${d.productId}::uuid FOR UPDATE`;
      const product = await tx.product.findUnique({ where: { id: d.productId }, select: { id: true, isActive: true } });
      if (!product || !product.isActive) throw new BenchmarkError('An active product is required.');
      const before = d.priceId ? await tx.productCleanPrice.findUnique({ where: { id: d.priceId } }) : null;
      if (d.priceId && (!before || before.productId !== product.id)) throw new BenchmarkError('Benchmark not found for this product.');
      const values = { currency: d.currency, pricePerKg: d.pricePerKg, effectiveDate: new Date(`${d.effectiveDate}T00:00:00.000Z`), sourceNote: d.sourceNote || null };
      const duplicate = await tx.productCleanPrice.findFirst({ where: { productId: d.productId, currency: d.currency, effectiveDate: values.effectiveDate, ...(d.priceId ? { id: { not: d.priceId } } : {}) }, select: { id: true } });
      if (duplicate) throw new BenchmarkError('A benchmark already exists for this product, currency and date.');
      const after = before
        ? await tx.productCleanPrice.update({ where: { id: before.id }, data: values })
        : await tx.productCleanPrice.create({ data: { productId: product.id, ...values } });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'PRODUCT_CLEAN_PRICE', entityId: after.id, action: before ? 'UPDATE' : 'CREATE', before, after: { record: after, changeReason: d.changeReason || null } });
    });
  } catch (e) {
    if (e instanceof BenchmarkError) return { error: e.message };
    if (typeof e === 'object' && e !== null && 'code' in e && e.code === 'P2002') return { error: 'A benchmark already exists for this product, currency and date.' };
    return { error: 'The benchmark could not be saved. No changes were committed.' };
  }
  revalidatePath('/inventory/products');
  return { ok: true, message: 'Benchmark saved and audited.' };
}
