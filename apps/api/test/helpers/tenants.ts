import { randomUUID } from 'node:crypto';
import type { PlatformDb } from '../../src/database/platform-db.service.js';
import type { TenantStatus } from '../../src/generated/prisma/enums.js';

export interface SeededTenant {
  id: string;
  slug: string;
  host: string;
}

/** Creates a tenant with a verified subdomain directly through the platform client. */
export async function seedTenant(db: PlatformDb, opts: { status?: TenantStatus; slug?: string } = {}): Promise<SeededTenant> {
  const slug = opts.slug ?? `t${randomUUID().slice(0, 8)}`;
  const host = `${slug}.lab.test`;
  const tenant = await db.tenant.create({
    data: {
      slug,
      status: opts.status ?? 'ACTIVE',
      legalName: `Legal ${slug}`,
      nameAr: `معمل ${slug}`,
      nameEn: `Lab ${slug}`,
      contactEmail: `${slug}@example.test`,
      contactPhone: '+201000000000',
      tenantDomains: { create: { hostname: host, type: 'SUBDOMAIN', status: 'VERIFIED', isPrimary: true } },
    },
  });
  return { id: tenant.id, slug, host };
}

export async function seedBranch(db: PlatformDb, tenantId: string, code: string): Promise<{ id: string }> {
  return db.branch.create({
    data: { tenantId, code, nameAr: `فرع ${code}`, nameEn: `Branch ${code}`, addressAr: 'عنوان' },
    select: { id: true },
  });
}

export async function seedStaff(
  db: PlatformDb,
  tenantId: string,
  opts: { email?: string; phone?: string; password: string; isActive?: boolean; isOwner?: boolean },
): Promise<{ id: string }> {
  const { hashPassword } = await import('../../src/crypto/passwords.js');
  return db.user.create({
    data: {
      tenantId,
      email: opts.email ?? null,
      phone: opts.phone ?? null,
      passwordHash: await hashPassword(opts.password),
      fullNameAr: 'موظف اختبار',
      isActive: opts.isActive ?? true,
      isOwner: opts.isOwner ?? false,
    },
    select: { id: true },
  });
}

export async function seedPlatformUser(db: PlatformDb, email: string, password: string): Promise<{ id: string }> {
  const { hashPassword } = await import('../../src/crypto/passwords.js');
  return db.platformUser.create({ data: { email, passwordHash: await hashPassword(password), fullName: 'Platform Tester', role: 'SUPER_ADMIN' }, select: { id: true } });
}
