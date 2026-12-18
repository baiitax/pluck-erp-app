/**
 * Provision (or reset) a dedicated ACCOUNTANT account for portal review.
 *
 * The account is a MAKER only: `accounting.read` + `accounting.capture` and no
 * `accounting.approve` (see `src/lib/rbac.ts`), so it can draft bills, invoices,
 * journals and bank-feed categorisations but cannot approve its own work.
 *
 * Usage:
 *   npx tsx scripts/provision-accountant.ts <email> <staffCode> <fullName> <password>
 * Idempotent: an existing row is updated (password re-hashed, flags set) rather
 * than duplicated. Every change is written to `audit_logs` by the same
 * transaction.
 */
import { db } from '../src/lib/db';
import { hashPassword } from '../src/lib/password';
import { strongPasswordSchema } from '../src/schemas';
import { recordAuditLog } from '../src/services/audit-service';

async function main() {
  const [email, staffCode, fullName, password] = process.argv.slice(2);
  if (!email || !staffCode || !fullName || !password) {
    console.error('usage: tsx scripts/provision-accountant.ts <email> <staffCode> <fullName> <password>');
    process.exit(2);
  }
  const policy = strongPasswordSchema.safeParse(password);
  if (!policy.success) {
    console.error('password rejected:', policy.error.issues[0]?.message);
    process.exit(2);
  }

  const actor = await db.user.findFirstOrThrow({
    where: { role: 'DIRECTOR', isActive: true, email: 'musaddiq.talle@pluckagro.com' },
    select: { id: true },
  });
  const passwordHash = await hashPassword(password);
  const normalizedEmail = email.trim().toLowerCase();

  const user = await db.$transaction(async (tx) => {
    const existing = await tx.user.findFirst({
      where: { OR: [{ email: normalizedEmail }, { staffCode }] },
      select: { id: true, email: true },
    });
    if (existing) {
      const updated = await tx.user.update({
        where: { id: existing.id },
        data: {
          fullName, email: normalizedEmail, staffCode, role: 'ACCOUNTANT',
          passwordHash, isActive: true, mustChangePassword: false,
          sessionVersion: { increment: 1 },
        },
        select: { id: true, email: true, staffCode: true, fullName: true, role: true },
      });
      await recordAuditLog(tx, {
        actorId: actor.id, actorRole: 'DIRECTOR', entityType: 'USER', entityId: updated.id,
        action: 'UPDATE', before: { email: existing.email }, after: { email: updated.email, role: 'ACCOUNTANT', reset: true },
      });
      return updated;
    }
    const created = await tx.user.create({
      data: {
        staffCode, fullName, email: normalizedEmail, passwordHash,
        role: 'ACCOUNTANT', isActive: true, mustChangePassword: false,
      },
      select: { id: true, email: true, staffCode: true, fullName: true, role: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.id, actorRole: 'DIRECTOR', entityType: 'USER', entityId: created.id,
      action: 'CREATE', after: { email: created.email, role: created.role, isActive: true, mustChangePassword: false },
    });
    return created;
  });

  console.log(JSON.stringify(user));
  process.exit(0);
}
void main();
