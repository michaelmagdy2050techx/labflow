/**
 * Creates a platform console user. There is no public sign-up for the console by design.
 *   LABFLOW_NEW_USER_PASSWORD='…' pnpm --filter @labflow/api cli:create-platform-user -- --email you@example.com --name "Your Name" [--role SUPER_ADMIN]
 * The password is read from the environment so it never appears in shell history or process lists.
 * MFA enrolment is forced at the first sign-in.
 */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { config } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { hashPassword, passwordProblem } from '../crypto/passwords.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { PlatformRole } from '../generated/prisma/enums.js';

config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)), quiet: true });

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string', default: 'SUPER_ADMIN' } } });
  const email = values.email?.trim().toLowerCase();
  const password = process.env['LABFLOW_NEW_USER_PASSWORD'] ?? '';
  const role = values.role as PlatformRole;
  if (!email || !values.name) throw new Error('--email and --name are required');
  if (!Object.values(PlatformRole).includes(role)) throw new Error(`--role must be one of ${Object.values(PlatformRole).join(', ')}`);
  const problem = passwordProblem(password);
  if (problem) throw new Error(`LABFLOW_NEW_USER_PASSWORD: ${problem}`);

  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env['PLATFORM_DATABASE_URL']! }) });
  try {
    const user = await db.platformUser.create({ data: { email, fullName: values.name, role, passwordHash: await hashPassword(password) } });
    await db.platformAuditLog.create({ data: { action: 'platform_user.created_by_cli', entityType: 'PlatformUser', entityId: user.id } });
    console.log(`Created ${role} ${email}. Sign in on the console host; MFA enrolment is required on first sign-in.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
