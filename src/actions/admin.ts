'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { recordAuditLog } from '@/services/audit-service';
import { requireActionSession } from '@/lib/session';
import { hashPassword } from '@/lib/password';
import { strongPasswordSchema, userSchema } from '@/schemas';

export interface ActionState { error?: string; ok?: boolean; message?: string }

export async function createUserAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession(); } catch (e) { return { error: (e as Error).message }; }
  if (!['DIRECTOR', 'CFO'].includes(session.role) || session.mustChangePassword) return { error: 'FORBIDDEN' };
  const parsed = userSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const passwordCheck = strongPasswordSchema.safeParse(d.password);
  if (!passwordCheck.success) return { error: passwordCheck.error.issues[0]?.message ?? 'Invalid password' };

  const dupe = await db.user.findFirst({ where: { OR: [{ email: d.email.toLowerCase() }, { staffCode: d.staffCode }] } });
  if (dupe) return { error: 'A user with that email or staff code already exists.' };

  const passwordHash = await hashPassword(d.password);
  await db.$transaction(async tx => {
    const u = await tx.user.create({ data: { staffCode: d.staffCode, fullName: d.fullName, email: d.email.toLowerCase(), phone: d.phone || null, passwordHash, role: d.role, mustChangePassword: true } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'USER', entityId: u.id, action: 'CREATE', after: { email: u.email, role: u.role, isActive: u.isActive, mustChangePassword: u.mustChangePassword } });
  });
  revalidatePath('/settings/users'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  revalidatePath('/dashboard/executive');
  return { ok: true, message: `User ${d.fullName} created (${d.role}).` };
}

export async function toggleUserActiveAction(formData: FormData): Promise<void> {
  const session = await requireActionSession();
  if (!['DIRECTOR', 'CFO'].includes(session.role) || session.mustChangePassword) throw new Error('FORBIDDEN');
  const id = String(formData.get('id') ?? '');
  if (!id) throw new Error('User id required.');
  if (id === session.userId) throw new Error('Cannot change your own activation status.');
  await db.$transaction(async tx => {
    // Lock the full director set in a consistent order to avoid concurrent lockout.
    await tx.$queryRaw`SELECT id FROM public.users WHERE role = 'DIRECTOR' ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM public.users WHERE id = ${id}::uuid FOR UPDATE`;
    const u = await tx.user.findUniqueOrThrow({ where: { id } });
    if (u.role === 'DIRECTOR' && u.isActive) {
      const remaining = await tx.user.count({ where: { role: 'DIRECTOR', isActive: true, id: { not: id } } });
      if (remaining === 0) throw new Error('Cannot deactivate the last active Director.');
    }
    await tx.user.update({ where: { id }, data: { isActive: !u.isActive } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'USER', entityId: id, action: u.isActive ? 'DEACTIVATE' : 'ACTIVATE', before: { isActive: u.isActive, role: u.role }, after: { isActive: !u.isActive, role: u.role } });
  }, { isolationLevel: 'Serializable' });
  revalidatePath('/settings/users'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  revalidatePath('/dashboard/executive');
}
