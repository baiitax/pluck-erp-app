/**
 * ============================================================================
 *  FIX EXPORT CUSTOMER COUNTRIES — the ETL defaulted every buyer to Nigeria
 *  ---------------------------------------------------------------------------
 *  `customers.country` defaults to 'Nigeria', so the legacy import stamped it on
 *  every buyer regardless of address. The commercial invoice, packing slip and
 *  acknowledgment letter print the customer's address block straight from this
 *  record, so the Hamburg buyers were being shown as "Nigeria".
 *
 *  Two of the addresses on file are plainly German (the postal code line says
 *  D-22765 Hamburg / 20539 Hamburg), so those two are corrected here. The other
 *  rows are left alone: NEXIRA carries a French postal line but the record does
 *  not state the country and this script will not infer one.
 *
 *  IDEMPOTENT. Each change is audited (CUSTOMER / UPDATE_COUNTRY).
 *
 *    npx tsx scripts/fix-customer-countries.ts --preview
 *    npx tsx scripts/fix-customer-countries.ts --apply
 * ============================================================================
 */
import 'dotenv/config';

process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106';

/** company_name → correct country, only where the address on file proves it. */
const FIXES: Array<{ company: string; country: string; evidence: string }> = [
  { company: 'Norevo GmBH', country: 'Germany', evidence: 'D-22765 Hamburg' },
  { company: 'WILLY BENECKE', country: 'Germany', evidence: '20539 Hamburg' },
];

async function main() {
  const APPLY = process.argv.includes('--apply');
  const { db } = await import('../src/lib/db');
  const { recordAuditLog } = await import('../src/services/audit-service');

  console.log(`${APPLY ? 'APPLY' : 'PREVIEW'} — customer countries\n`);
  let changed = 0;

  for (const fix of FIXES) {
    const customer = await db.customer.findFirst({
      where: { companyName: fix.company },
      select: { id: true, companyName: true, country: true, addressLine2: true },
    });
    if (!customer) {
      console.log(`  MISSING  ${fix.company}`);
      continue;
    }
    if (customer.country === fix.country) {
      console.log(`  OK       ${fix.company} — already ${fix.country}`);
      continue;
    }
    console.log(`  SET      ${fix.company} — "${customer.country}" → "${fix.country}" (address line "${customer.addressLine2}")`);
    changed += 1;
    if (APPLY) {
      await db.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(`SELECT id FROM public.customers WHERE id = $1::uuid FOR UPDATE`, customer.id);
        await tx.$executeRawUnsafe(`UPDATE public.customers SET country = $2, updated_at = now() WHERE id = $1::uuid`, customer.id, fix.country);
        await recordAuditLog(tx, {
          actorId: ACTOR,
          actorRole: 'DIRECTOR',
          entityType: 'CUSTOMER',
          entityId: customer.id,
          action: 'UPDATE_COUNTRY',
          before: { country: customer.country },
          after: { country: fix.country, evidence: fix.evidence },
        });
      });
    }
  }

  console.log(`\n${APPLY ? 'Updated' : 'Would update'} ${changed} customer(s).`);
  if (!APPLY) console.log('Re-run with --apply to write.');
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
