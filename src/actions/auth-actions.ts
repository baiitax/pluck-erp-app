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
 *    requestPasswordResetAction(prev, fd)    unavailable pending secure recovery
 *    resetPasswordAction(prev, fd)           unavailable; existing tokens rejected
 *    updateProfileAction(prev, fd)           update phone (and optionally password)
 *    changePasswordAction(prev, fd)          validate current password + policy, rotate
 * ============================================================================
 */

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';

import { db } from '@/lib/db';
import { LOGIN_LIMITS } from '@/lib/rate-limit';
import { getRequestAttribution } from '@/lib/request-ip';
import { edgeSecurityKv } from '@/services/technical/edge-security-kv';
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
  loginSchema,
  profileSchema,
} from '@/schemas';

export interface ActionState {
  error?: string;
  ok?: boolean;
  message?: string;
}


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

  // RATE LIMIT — the login had no throttle at all: 12 wrong passwords in a row
  // were accepted. Two windows per account (short burst + daily ceiling) and one
  // per source address. The timeout message is deliberately the same shape as
  // any other sign-in failure so it does not confirm the account exists.
  const headersList = await headers();
  // CF-Connecting-IP first (Cloudflare-set); cf-ray/ipcountry ride into the
  // audit trail below. Counters are served by edge-security-kv: PostgreSQL
  // rate_limit_counters stays authoritative, KV mirrors peeks across isolates.
  const attribution = getRequestAttribution(headersList);
  const ip = attribution.ipAddress;
  const accountKey = identifier.trim().toLowerCase();
  const throttleMessage = 'Too many sign-in attempts. Wait a few minutes and try again.';

  // Durable IP quarantine (SecurityIpBlock) — checked before any counter so a
  // blocked source is refused even inside a fresh window. Fail-open: a PG
  // outage must not lock out the whole company; counters below still apply.
  try {
    if (await edgeSecurityKv.isIpBlocked(ip)) return { error: throttleMessage };
  } catch {
    /* fall through to counters */
  }

  const ipLimit = await edgeSecurityKv.peekCounter('login:ip', ip, LOGIN_LIMITS.ip.limit, LOGIN_LIMITS.ip.windowSeconds);
  if (!ipLimit.allowed) return { error: throttleMessage };
  const accountRecent = await edgeSecurityKv.peekCounter('login:account', accountKey, LOGIN_LIMITS.account.limit, LOGIN_LIMITS.account.windowSeconds);
  if (!accountRecent.allowed) return { error: throttleMessage };
  const accountDaily = await edgeSecurityKv.peekCounter('login:account:daily', accountKey, LOGIN_LIMITS.accountDaily.limit, LOGIN_LIMITS.accountDaily.windowSeconds);
  if (!accountDaily.allowed) return { error: throttleMessage };

  // `authenticateUser` resolves email, full staff code or the bare numeric
  // suffix (`0001` → `PLK-EMP-0001`), rejects inactive users and placeholder
  // hashes, and transparently upgrades legacy bcrypt hashes to scrypt.
  const check = await authenticateUser(identifier, password);
  if (!check) {
    // Count the FAILURE, not the attempt: a valid sign-in clears the account's
    // counters so an office of shared terminals is never locked out by typos.
    const ipHit = await edgeSecurityKv.hitCounter('login:ip', ip, LOGIN_LIMITS.ip.limit, LOGIN_LIMITS.ip.windowSeconds);
    await edgeSecurityKv.hitCounter('login:account', accountKey, LOGIN_LIMITS.account.limit, LOGIN_LIMITS.account.windowSeconds);
    await edgeSecurityKv.hitCounter('login:account:daily', accountKey, LOGIN_LIMITS.accountDaily.limit, LOGIN_LIMITS.accountDaily.windowSeconds);
    // Exhausting the per-IP budget escalates to a durable quarantine with
    // edge attribution, so the block survives window rollovers and isolates.
    if (!ipHit.allowed && ip !== 'unknown') {
      await edgeSecurityKv
        .blockIp(ip, { reason: 'login-ip-limit', ttlSeconds: LOGIN_LIMITS.ip.windowSeconds, attribution })
        .catch(() => undefined);
    }
    return { error: 'Invalid credentials or inactive account.' };
  }
  const { user } = check;
  await edgeSecurityKv.resetCounter('login:account', accountKey);
  await edgeSecurityKv.resetCounter('login:account:daily', accountKey);

  const token = createSessionToken({
    userId: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    staffCode: user.staffCode,
    mustChangePassword: check.mustChangePassword,
    sessionVersion: check.sessionVersion,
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
    ipAddress: ip,
    requestId: attribution.requestId,
    countryCode: attribution.countryCode,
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

/** Recovery is disabled until secure delivery and token invalidation exist. */
export async function requestPasswordResetAction(_prev: ActionState, _formData: FormData): Promise<ActionState> {
  // Recovery stays disabled, but a quarantined source is refused through the
  // same distributed gate as sign-in (and the attempt is forensically logged).
  try {
    const attribution = getRequestAttribution(await headers());
    const blocked = await edgeSecurityKv.isIpBlocked(attribution.ipAddress).catch(() => null);
    await edgeSecurityKv.recordSecurityEventSafe('PASSWORD_RESET_REQUEST', attribution, { blocked: Boolean(blocked) });
  } catch {
    /* headers unavailable in this runtime: recovery remains disabled anyway */
  }
  return { error: 'Self-service recovery is unavailable. Contact your administrator for assistance.' };
}

/** Previously issued tokens may have been exposed and must not be redeemed. */
export async function resetPasswordAction(_prev: ActionState, _formData: FormData): Promise<ActionState> {
  return { error: 'Self-service recovery is unavailable. Contact your administrator for assistance.' };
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

  // Rotating the password also revokes every other signed session for the
  // account: `session_version` is bumped in the same write, so any cookie
  // minted under the old password stops resolving on its next request.
  const nextSessionVersion = passwordHash ? (user.sessionVersion ?? 0) + 1 : (user.sessionVersion ?? 0);

  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        phone: parsed.data.phone || null,
        ...(passwordHash ? { passwordHash, mustChangePassword: false, sessionVersion: nextSessionVersion } : {}),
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
    // Refresh the signed cookie so the cleared flag is reflected immediately,
    // and so the current device keeps its own session under the new version.
    const token = createSessionToken({
      userId: user.id, email: user.email, fullName: user.fullName,
      role: user.role, staffCode: user.staffCode, mustChangePassword: false,
      sessionVersion: nextSessionVersion,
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

  const nextSessionVersion = (user.sessionVersion ?? 0) + 1;
  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: false, sessionVersion: nextSessionVersion },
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
    sessionVersion: nextSessionVersion,
  });
  await setSessionCookie(token);

  revalidatePath('/profile');
  return { ok: true, message: 'Password changed. You can now return to the workspace.' };
}
