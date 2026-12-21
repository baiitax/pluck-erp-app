/**
 * ============================================================================
 *  PROVISION THE MANUAL'S ROLE ACCOUNTS (idempotent, non-destructive)
 *  ---------------------------------------------------------------------------
 *  The Master Operations Manual has a Role Credentials & Access Directory that
 *  must list a VERIFIED, working sign-in for every one of the seven roles.
 *
 *  Production already carries the real staff accounts (DIRECTOR, CFO, CFO,
 *  HOD, OPERATIONS_STAFF, FARM_MANAGER, ACCOUNTANT) but their passwords are
 *  held by the staff and cannot (and must not) be reset from here. What the
 *  manual needs is a documented demo/manual account per role with a password
 *  this build can prove with `verifyPassword()`.
 *
 *  This script creates (or re-pins) the four `*.manual@pluckagro.com` accounts
 *  that close the gaps — HR_MANAGER (which had no user at all), the second
 *  site-scoped FARM_MANAGER (Abuja), plus a reviewer for HOD and OPERATIONS
 *  STAFF so the manual does not publish the personal staff credentials:
 *
 *      director.manual@pluckagro.com DIRECTOR       full oversight
 *      cfo.manual@pluckagro.com      CFO            finance approval
 *      accountant.manual@...         ACCOUNTANT     books / bank feeds
 *      hr.manual@pluckagro.com       HR_MANAGER     full HR lifecycle
 *      farm.abuja.manual@...         FARM_MANAGER   scoped to FRM-ABUJA-01
 *      hod.manual@pluckagro.com      HOD            Kano floor
 *      ops.manual@pluckagro.com      OPERATIONS_STAFF Kano floor
 *
 *  Idempotent: an existing row (matched on email or staff code) is updated in
 *  place — password re-hashed, flags reset, `session_version` bumped so any
 *  older session dies. It never deletes a user, never touches business tables,
 *  and refuses to run against any database whose host is not the configured
 *  production pooler (`PLUCK_DATABASE_URL` / `DATABASE_URL`).
 *
 *  Usage:
 *      npx tsx scripts/provision-manual-roles.ts            # dry run
 *      npx tsx scripts/provision-manual-roles.ts --apply
 * ============================================================================
 */
import 'dotenv/config';

import { db } from '../src/lib/db';
import { hashPassword, verifyPassword } from '../src/lib/password';
import { allocateRef } from '../src/lib/ref-sequence';
import { recordAuditLog } from '../src/services/audit-service';

/** The password every manual account is pinned to. Supplied by the environment
 *  via MANUAL_PASSWORD — never committed. Rotate after the build. */
const MANUAL_PASSWORD = process.env.MANUAL_PASSWORD?.trim() ?? '';
if (!MANUAL_PASSWORD) {
  console.error('Set MANUAL_PASSWORD in the environment before running this script.');
  process.exit(1);
}

interface ManualAccount {
  role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' | 'HR_MANAGER' | 'FARM_MANAGER' | 'HOD' | 'OPERATIONS_STAFF';
  staffCode: string;
  fullName: string;
  email: string;
  /** Present only for FARM_MANAGER: the farm site the account is scoped to. */
  siteCode?: string;
  specialization?: string;
}

const ACCOUNTS: ManualAccount[] = [
  {
    role: 'DIRECTOR',
    staffCode: 'PLK-MAN-0001',
    fullName: 'Aminu Bello (Manual — Director)',
    email: 'director.manual@pluckagro.com',
  },
  {
    role: 'CFO',
    staffCode: 'PLK-MAN-0002',
    fullName: 'Zainab Yusuf (Manual — CFO)',
    email: 'cfo.manual@pluckagro.com',
  },
  {
    role: 'ACCOUNTANT',
    staffCode: 'PLK-MAN-0003',
    fullName: 'Tunde Okafor (Manual — Accountant)',
    email: 'accountant.manual@pluckagro.com',
  },
  {
    role: 'HR_MANAGER',
    staffCode: 'PLK-MAN-0005',
    fullName: 'Hauwa Sani (Manual)',
    email: 'hr.manual@pluckagro.com',
  },
  {
    role: 'FARM_MANAGER',
    staffCode: 'PLK-MAN-0006',
    fullName: 'Emeka Nwosu (Manual — Abuja)',
    email: 'farm.abuja.manual@pluckagro.com',
    siteCode: 'FRM-ABUJA-01',
    specialization: 'Poultry Operations — Abuja Integrated Farm',
  },
  {
    role: 'HOD',
    staffCode: 'PLK-MAN-0007',
    fullName: 'Sadiq Lawal (Manual)',
    email: 'hod.manual@pluckagro.com',
  },
  {
    role: 'OPERATIONS_STAFF',
    staffCode: 'PLK-MAN-0008',
    fullName: 'Rukayat Adeniyi (Manual)',
    email: 'ops.manual@pluckagro.com',
  },
];

async function main() {
  const apply = process.argv.includes('--apply');
  const url = process.env.PLUCK_DATABASE_URL?.trim() || process.env.DATABASE_URL || '';
  if (!url) throw new Error('DATABASE_URL / PLUCK_DATABASE_URL is required.');
  const host = new URL(url).hostname;
  if (!/pooler\.supabase\.com$|neon\.tech$/.test(host)) {
    throw new Error(`Refusing to provision manual accounts against non-production host "${host}".`);
  }

  // The audit actor for every row this script writes is a real Director.
  const actor = await db.user.findFirst({
    where: { role: 'DIRECTOR', isActive: true },
    select: { id: true, email: true },
    orderBy: { createdAt: 'asc' },
  });
  if (!actor) throw new Error('No active DIRECTOR to attribute the audit rows to.');

  console.log(`▸ Provisioning ${ACCOUNTS.length} manual role accounts against ${host} ${apply ? '(APPLY)' : '(dry run)'}`);
  console.log(`  audit actor: ${actor.email}`);
  console.log(`  pinned password: ${MANUAL_PASSWORD}\n`);

  for (const acct of ACCOUNTS) {
    const email = acct.email.toLowerCase();
    const existing = await db.user.findFirst({
      where: { OR: [{ email }, { staffCode: acct.staffCode }] },
      select: { id: true, email: true, staffCode: true, role: true, fullName: true },
    });

    const site = acct.siteCode
      ? await db.farmSite.findFirst({ where: { siteCode: acct.siteCode }, select: { id: true, siteCode: true, name: true } })
      : null;
    if (acct.siteCode && !site) throw new Error(`Farm site ${acct.siteCode} not found.`);

    if (!apply) {
      console.log(`  ${existing ? 'UPDATE' : 'CREATE'}  ${acct.role.padEnd(17)} ${acct.email.padEnd(34)} ${acct.staffCode}${site ? `  site=${site.siteCode}` : ''}`);
      continue;
    }

    const passwordHash = await hashPassword(MANUAL_PASSWORD);
    const userId = await db.$transaction(async (tx) => {
      let id: string;
      if (existing) {
        const u = await tx.user.update({
          where: { id: existing.id },
          data: {
            fullName: acct.fullName,
            email,
            staffCode: acct.staffCode,
            role: acct.role,
            passwordHash,
            isActive: true,
            mustChangePassword: false,
            sessionVersion: { increment: 1 },
          },
          select: { id: true },
        });
        id = u.id;
        await recordAuditLog(tx, {
          actorId: actor.id,
          actorRole: 'DIRECTOR',
          entityType: 'USER',
          entityId: id,
          action: 'UPDATE',
          before: { email: existing.email, role: existing.role, fullName: existing.fullName },
          after: { email, role: acct.role, fullName: acct.fullName, manualAccount: true, passwordReset: true },
        });
      } else {
        const u = await tx.user.create({
          data: {
            staffCode: acct.staffCode,
            fullName: acct.fullName,
            email,
            passwordHash,
            role: acct.role,
            isActive: true,
            mustChangePassword: false,
          },
          select: { id: true },
        });
        id = u.id;
        await recordAuditLog(tx, {
          actorId: actor.id,
          actorRole: 'DIRECTOR',
          entityType: 'USER',
          entityId: id,
          action: 'CREATE',
          after: { email, role: acct.role, staffCode: acct.staffCode, fullName: acct.fullName, manualAccount: true, isActive: true, mustChangePassword: false },
        });
      }

      // FARM_MANAGER must carry a site-scoped FarmManager profile: the profile
      // is what `resolveFarmScope()` reads to keep Kano and Abuja apart.
      if (acct.role === 'FARM_MANAGER' && site) {
        const profile = await tx.farmManager.findUnique({ where: { userId: id }, select: { id: true, managerCode: true, primaryFarmSiteId: true } });
        if (profile) {
          await tx.farmManager.update({
            where: { id: profile.id },
            data: {
              primaryFarmSiteId: site.id,
              assignedSiteIds: [site.id],
              canViewAllSites: false,
              specialization: acct.specialization ?? null,
              isActive: true,
            },
          });
        } else {
          const managerCode = await allocateRef(tx, { prefix: 'FM', table: 'farm_managers', column: 'manager_code', width: 3 });
          await tx.farmManager.create({
            data: {
              managerCode,
              userId: id,
              primaryFarmSiteId: site.id,
              assignedSiteIds: [site.id],
              canViewAllSites: false,
              specialization: acct.specialization ?? null,
              dailyExpenseRequestLimitNgn: '250000.00',
              mortalityAlertThresholdPct: '0.50',
              appointedAt: new Date(),
              appointedById: actor.id,
              isActive: true,
            },
          });
          await recordAuditLog(tx, {
            actorId: actor.id,
            actorRole: 'DIRECTOR',
            entityType: 'FARM_MANAGER',
            entityId: id,
            action: 'APPOINT',
            after: { managerCode, role: 'FARM_MANAGER', primaryFarmSiteId: site.id, siteCount: 1, manualAccount: true },
          });
        }
      }
      return id;
    });

    // Prove the credential immediately: the manual prints only what verifies.
    const row = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true, email: true, role: true, staffCode: true } });
    const ok = await verifyPassword(MANUAL_PASSWORD, row.passwordHash);
    console.log(`  ${existing ? 'updated' : 'created'}  ${row.role.padEnd(17)} ${row.email.padEnd(34)} ${row.staffCode}  verify=${ok ? 'OK' : 'FAILED'}${site ? `  site=${site.siteCode}` : ''}`);
    if (!ok) throw new Error(`Verification failed for ${row.email}`);
  }

  console.log(`\n${apply ? '✅' : 'ℹ️ '} manual role accounts ${apply ? 'provisioned and verified' : 'planned (re-run with --apply)'}.`);
  process.exit(0);
}

main().catch((e) => {
  console.error('❌', e.message ?? e);
  process.exit(1);
});
