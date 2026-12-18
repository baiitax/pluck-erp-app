'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { recordAuditLog } from '@/services/audit-service';
import { requireActionSession } from '@/lib/session';
import { hashPassword } from '@/lib/password';
import { resolvePrimaryFarmSite } from '@/lib/farm-manager-appointment';
import { strongPasswordSchema, userSchema } from '@/schemas';
import { allocateRef } from '@/lib/ref-sequence';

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

  // FARM_MANAGER requires a farm profile; validate before opening the transaction.
  let farmProfile: { primarySiteId: string; siteIds: string[]; specialization: string | null; license: string | null; limit: string; threshold: string } | null = null;
  if (d.role === 'FARM_MANAGER') {
    const sites = await db.farmSite.findMany({ where: { isActive: true }, select: { id: true, siteCode: true } });
    // One rule for both entry points — see lib/farm-manager-appointment.ts.
    // With a single active site the primary is filled in; with several it must
    // be chosen, because that site scopes everything the manager can see.
    const resolved = resolvePrimaryFarmSite(d.primaryFarmSiteId, sites);
    if (!resolved.ok) return { error: resolved.error };
    const primary = resolved.siteId;
    const valid = new Set(sites.map(x => x.id));
    let assigned: string[] = [];
    if (d.assignedSiteIds) { try { const p = JSON.parse(d.assignedSiteIds); if (Array.isArray(p)) assigned = p.filter((x): x is string => typeof x === 'string' && valid.has(x)); } catch { assigned = []; } }
    const merged = Array.from(new Set([primary, ...assigned]));
    farmProfile = {
      primarySiteId: primary,
      siteIds: merged,
      specialization: d.specialization ? d.specialization : null,
      license: d.licenseOrVetRegNo ? d.licenseOrVetRegNo : null,
      limit: d.dailyExpenseRequestLimitNgn && d.dailyExpenseRequestLimitNgn !== '' ? String(d.dailyExpenseRequestLimitNgn) : '250000.00',
      threshold: d.mortalityAlertThresholdPct && d.mortalityAlertThresholdPct !== '' ? String(d.mortalityAlertThresholdPct) : '0.50',
    };
  }

  const passwordHash = await hashPassword(d.password);
  try {
    await db.$transaction(async tx => {
    const u = await tx.user.create({ data: { staffCode: d.staffCode, fullName: d.fullName, email: d.email.toLowerCase(), phone: d.phone || null, passwordHash, role: d.role, mustChangePassword: true } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'USER', entityId: u.id, action: 'CREATE', after: { email: u.email, role: u.role, isActive: u.isActive, mustChangePassword: u.mustChangePassword } });
    if (farmProfile) {
      // Allocated under the family lock inside the transaction: `count() + 1`
      // handed two managers appointed in the same minute the same code and the
      // second appointment failed on the unique index.
      const managerCode = await allocateRef(tx, { prefix: 'FM', table: 'farm_managers', column: 'manager_code', width: 3 });
      await tx.farmManager.create({ data: {
        managerCode, userId: u.id, primaryFarmSiteId: farmProfile.primarySiteId,
        assignedSiteIds: farmProfile.siteIds, canViewAllSites: false,
        specialization: farmProfile.specialization, licenseOrVetRegNo: farmProfile.license,
        dailyExpenseRequestLimitNgn: farmProfile.limit, mortalityAlertThresholdPct: farmProfile.threshold,
        appointedAt: new Date(), appointedById: session.userId, isActive: true,
      } });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'FARM_MANAGER', entityId: u.id, action: 'APPOINT', after: { managerCode, role: 'FARM_MANAGER', primaryFarmSiteId: farmProfile.primarySiteId, siteCount: farmProfile.siteIds.length } });
    }
    });
  } catch (e) {
    // The duplicate check above is a courtesy; the unique index is the control.
    // Two admins creating the same person at once used to surface the raw
    // P2002 as an unhandled error instead of a sentence an operator can act on.
    const code = typeof e === 'object' && e !== null && 'code' in e ? (e as { code?: string }).code : undefined;
    if (code === 'P2002') {
      return { error: 'A user with that email or staff code already exists.' };
    }
    return { error: 'The user could not be created. Nothing was saved.' };
  }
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
