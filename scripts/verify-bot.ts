/** Toggle the verification bot for a live check: activate + known password, or deactivate. */
import 'dotenv/config';
import { db } from '@/lib/db';
import { hashPassword } from '@/lib/password';

const EMAIL = 'zz.verify.bot@pluckagro.com';
const PASSWORD = 'Verify#Pluck#2026';

async function main() {
  const mode = process.argv[2];
  if (mode === 'on') {
    const hash = await hashPassword(PASSWORD);
    const user = await db.user.update({
      where: { email: EMAIL },
      data: { isActive: true, mustChangePassword: false, passwordHash: hash },
      select: { id: true, role: true, fullName: true },
    });
    console.log('activated', user.id, user.role, PASSWORD);
  } else {
    await db.user.update({ where: { email: EMAIL }, data: { isActive: false, passwordHash: 'x' } });
    console.log('deactivated');
  }
  process.exit(0);
}
void main();
