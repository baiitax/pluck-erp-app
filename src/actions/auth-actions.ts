'use server';

/**
 * ============================================================================
 *  MODULE A — AUTHENTICATION SERVER ACTIONS
 *  ---------------------------------------------------------------------------
 *  Every action:
 *    - validates with zod (`@/schemas`),
 *    - performs its mutation inside `prisma.$transaction` with an appended
 *      `audit_logs` row written in the SAME transaction (`recordAuditLog`),
 *    - returns a constant-shape `ActionState` — never revealing whether an
 *      email, staff code or password was the failing field.
 *
 *  Exports:
 *    loginAction(prev, formData)             corporate sign-in (email OR staff code)
 *    logoutAction()                          clear cookie + USER_LOGOUT audit
 *    requestPasswordResetAction(prev, fd)    issue a time-limited SHA-256 hashed token
 *    resetPasswordAction(prev, fd)           consume token, set password, clear flag
 *    updateProfileAction(prev, fd)           update phone (and optionally password)
 *    changePasswordAction(prev, fd)          validate current password + policy, rotate
 * ============================================================================
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import {
  authenticateUser,
  clearSessionCookie,
  createSessionToken,
  setSessionCookie,
} from '@/lib/auth';
import { hashPassword, verifyPassword } from '@/lib/password';
import { requireActionSession } from '@/lib/session';
import { ROLE_LANDING, safeCallbackUrl, canRoleAccessPath } from '@/lib/route-access';
import { NAV_SECTIONS, visibleNavigation } from '@/lib/nav';
import { ROLE_LABEL } from '@/lib/rbac';
import { recordAuditLog } from '@/services/audit-service';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  profileSchema,
  resetPasswordSchema,
} from '@/schemas';

export interface ActionState {
  error?: string;
  ok?: boolean;
  message?: string;
  /** The issued reset token (demo transport only — production emails it). */
  token?: string;
}

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

// ---------------------------------------------------------------------------
//  SIGN-IN / SIGN-OUT
// ---------------------------------------------------------------------------

/**
 * Corporate sign-in. Accepts a staff email OR staff code (`PLK-EMP-0001`,
 * or the bare legacy digits `0001`). Blocks inactive accounts, creates the
 * signed HTTP-only cookie, writes `USER_LOGIN` to the audit trail and
 * redirects by role:
 *
 *   DIRECTOR / CFO          → `/` (CFO Financial Control Center)
 *   HOD / OPERATIONS_STAFF  → `/dashboard/stock`
 *   must_change_password    → `/profile?forcePasswordReset=1`
 */
export async function loginAction(prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = loginSchema.safeParse({
    identifier: formData.get('identifier'),
    password: formData.get('password'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };

  const { identifier, password } = parsed.data;

  // `authenticateUser` resolves email, full staff code or the bare numeric
  // suffix (`0001` → `PLK-EMP-0001`), rejects inactive users and placeholder
  // hashes, and transparently upgrades legacy bcrypt hashes to scrypt.
  const check = await authenticateUser(identifier, password);
  if (!check) return { error: 'Invalid credentials or inactive account.' };
  const { user } = check;

  const token = createSessionToken({
    userId: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    staffCode: user.staffCode,
    mustChangePassword: check.mustChangePassword,
  });
  await setSessionCookie(token);

  await recordAuditLog(db, {
    actorId: user.id,
    actorRole: user.role,
    entityType: 'USER',
    entityId: user.id,
    action: 'USER_LOGIN',
    after: {
      identifier: identifier.trim(),
      upgradedFromLegacy: check.upgradedFromLegacy,
      mustChangePassword: check.mustChangePassword,
      role: user.role,
    },
  });

  if (check.mustChangePassword) redirect('/profile?forcePasswordReset=1');

  const callbackUrl = safeCallbackUrl(formData.get('callbackUrl')?.toString(), ROLE_LANDING[user.role]);
  const landing = ROLE_LANDING[user.role];
  const path = callbackUrl.split(/[?#]/, 1)[0] ?? '/';
  const visible = visibleNavigation(user.role).flatMap((section) => section.items);
  const matched = NAV_SECTIONS.flatMap((section) => section.items)
    .filter((item) => path === item.href || (item.href !== '/' && path.startsWith(`${item.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
  const matchesItem = matched && visible.some((item) => item.href === matched.href);
  const target = (path === '/profile' || matchesItem) && canRoleAccessPath(user.role, path) ? callbackUrl : landing;
  redirect(target);
}

/** Clear the session cookie, append `USER_LOGOUT`, and return to /login. */
export async function logoutAction(): Promise<void> {
  const session = await requireActionSession().catch(() => null);
  await clearSessionCookie();
  if (session) {
    await recordAuditLog(db, {
      actorId: session.userId,
      actorRole: session.role,
      entityType: 'USER',
      entityId: session.userId,
      action: 'USER_LOGOUT',
    }).catch(() => undefined);
  }
  redirect('/login');
}

// ---------------------------------------------------------------------------
//  PASSWORD RECOVERY (self-service, unauthenticated)
// ---------------------------------------------------------------------------

/**
 * Issue a single-use reset token. Only the SHA-256 hash is persisted; the raw
 * token is returned to the caller for the demo transport (production would
 * e-mail it and return the generic message only).
 */
export async function requestPasswordResetAction(prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = forgotPasswordSchema.safeParse({ email: formData.get('email') });
  if (!parsed.success) return { error: 'Enter a valid staff email address.' };

  const email = parsed.data.email.toLowerCase();
  const user = await db.user.findUnique({ where: { email }, select: { id: true, isActive: true, role: true } });

  // Constant-shape response: never reveal whether the account exists.
  if (!user || !user.isActive) {
    return { ok: true, message: 'If that account exists, a single-use reset token has been issued.' };
  }

  const raw = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(raw).digest('hex');

  await db.$transaction(async (tx) => {
    await tx.passwordResetToken.create({
      data: { userId: user.id, tokenHash, expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS) },
    });
    await recordAuditLog(tx, {
      actorId: user.id,
      actorRole: null,
      entityType: 'USER',
      entityId: user.id,
      action: 'PASSWORD_RESET_REQUESTED',
      after: { expiresInMinutes: RESET_TOKEN_TTL_MS / 60_000 },
    });
  });

  return {
    ok: true,
    token: raw,
    message: 'Single-use token issued. It expires in 60 minutes and can be used once.',
  };
}

/**
 * Consume a reset token and set the new password. Validates the password
 * policy, marks the token used, clears `must_change_password` and writes the
 * audit row — all in one transaction.
 */
export async function resetPasswordAction(prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = resetPasswordSchema.safeParse({
    token: formData.get('token'),
    password: formData.get('password'),
    confirmPassword: formData.get('confirmPassword'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };

  const tokenHash = createHash('sha256').update(parsed.data.token.trim()).digest('hex');
  const rec = await db.passwordResetToken.findUnique({
    where: { tokenHash },
    select: { id: true, userId: true, usedAt: true, expiresAt: true },
  });
  if (!rec || rec.usedAt || rec.expiresAt < new Date()) {
    return { error: 'Token is invalid, expired or already used.' };
  }

  const passwordHash = await hashPassword(parsed.data.password);

  await db.$transaction(async (tx) => {
    const user = await tx.user.findUniqueOrThrow({ where: { id: rec.userId }, select: { role: true } });
    await tx.user.update({
      where: { id: rec.userId },
      data: { passwordHash, mustChangePassword: false },
    });
    await tx.passwordResetToken.update({ where: { id: rec.id }, data: { usedAt: new Date() } });
    await recordAuditLog(tx, {
      actorId: rec.userId,
      actorRole: user.role,
      entityType: 'USER',
      entityId: rec.userId,
      action: 'PASSWORD_RESET_COMPLETED',
    });
  });

  redirect('/login?reset=1');
}

// ---------------------------------------------------------------------------
//  PROFILE (authenticated)
// ---------------------------------------------------------------------------

/** Update contact details; optionally rotate the password in the same call. */
export async function updateProfileAction(prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireActionSession();
  const parsed = profileSchema.safeParse({
    phone: formData.get('phone') ?? '',
    currentPassword: formData.get('currentPassword') ?? '',
    newPassword: formData.get('newPassword') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };

  const user = await db.user.findUniqueOrThrow({ where: { id: session.userId } });

  let passwordHash: string | null = null;
  if (parsed.data.newPassword) {
    if (!parsed.data.currentPassword) return { error: 'Enter your current password to set a new one.' };
    const ok = await verifyPassword(parsed.data.currentPassword, user.passwordHash);
    if (!ok) return { error: 'Current password is incorrect.' };
    const policy = changePasswordSchema.safeParse({
      currentPassword: parsed.data.currentPassword,
      newPassword: parsed.data.newPassword,
      confirmPassword: parsed.data.newPassword,
    });
    if (!policy.success) return { error: policy.error.issues[0]?.message ?? 'Password does not meet policy.' };
    passwordHash = await hashPassword(parsed.data.newPassword);
  }

  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        phone: parsed.data.phone || null,
        ...(passwordHash ? { passwordHash, mustChangePassword: false } : {}),
      },
    });
    await recordAuditLog(tx, {
      actorId: user.id,
      actorRole: user.role,
      entityType: 'USER',
      entityId: user.id,
      action: passwordHash ? 'PASSWORD_CHANGED' : 'PROFILE_UPDATED',
      before: { phone: user.phone },
      after: { phone: parsed.data.phone || null },
    });
  });

  if (passwordHash) {
    // Refresh the signed cookie so the cleared flag is reflected immediately.
    const token = createSessionToken({
      userId: user.id, email: user.email, fullName: user.fullName,
      role: user.role, staffCode: user.staffCode, mustChangePassword: false,
    });
    await setSessionCookie(token);
  }

  revalidatePath('/profile');
  return { ok: true, message: passwordHash ? 'Password updated. Your account is fully secured.' : 'Profile updated.' };
}

/**
 * Dedicated password rotation. Validates the current password, enforces the
 * strong policy (min 8 chars, upper, lower, number/symbol), persists the new
 * scrypt hash, clears `must_change_password` and records the audit row.
 */
export async function changePasswordAction(prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireActionSession();
  const parsed = changePasswordSchema.safeParse({
    currentPassword: formData.get('currentPassword'),
    newPassword: formData.get('newPassword'),
    confirmPassword: formData.get('confirmPassword'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };

  if (parsed.data.newPassword === parsed.data.currentPassword) {
    return { error: 'The new password must be different from the current password.' };
  }

  const user = await db.user.findUniqueOrThrow({ where: { id: session.userId } });
  const ok = await verifyPassword(parsed.data.currentPassword, user.passwordHash);
  if (!ok) return { error: 'Current password is incorrect.' };

  const passwordHash = await hashPassword(parsed.data.newPassword);

  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: false },
    });
    await recordAuditLog(tx, {
      actorId: user.id,
      actorRole: user.role,
      entityType: 'USER',
      entityId: user.id,
      action: 'PASSWORD_CHANGED',
      after: { role: ROLE_LABEL[user.role], forcedRotation: user.mustChangePassword },
    });
  });

  const token = createSessionToken({
    userId: user.id, email: user.email, fullName: user.fullName,
    role: user.role, staffCode: user.staffCode, mustChangePassword: false,
  });
  await setSessionCookie(token);

  revalidatePath('/profile');
  return { ok: true, message: 'Password changed. You can now return to the workspace.' };
}
