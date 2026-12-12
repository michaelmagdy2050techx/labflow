import { randomInt } from 'node:crypto';
import { RbacService } from '../../src/rbac/rbac.service.js';
import type { TestApp } from './app.js';
import { HostClient } from './http.js';
import { staffSignIn } from './staff.js';
import { seedBranch, seedStaff, seedTenant, type SeededTenant } from './tenants.js';

export interface SeededLab {
  lab: SeededTenant;
  owner: HostClient;
  branchA: string;
  branchB: string;
}

/** An active lab with two branches, generous limits and a signed-in owner (two-step done). */
export async function seedLab(t: TestApp, limits: { branches: number; users: number; orders?: number } = { branches: 10, users: 50 }): Promise<SeededLab> {
  const lab = await seedTenant(t.platformDb);
  await seedStaff(t.platformDb, lab.id, { email: `owner@${lab.slug}.test`, password: 'owner password long', isOwner: true });
  await t.app.get(RbacService).assignOwners(lab.id);
  const a = await seedBranch(t.platformDb, lab.id, 'A');
  const b = await seedBranch(t.platformDb, lab.id, 'B');
  for (const [featureKey, n] of [['limit.branches', limits.branches], ['limit.users', limits.users], ['limit.orders_monthly', limits.orders ?? 1000]] as const) {
    await t.platformDb.tenantEntitlementOverride.create({ data: { tenantId: lab.id, featureKey, enabled: true, limitValue: BigInt(n), reason: 'test' } });
  }
  const { c } = await staffSignIn(t, lab.host, `owner@${lab.slug}.test`, 'owner password long');
  return { lab, owner: c, branchA: a.id, branchB: b.id };
}

/**
 * A signed-in employee created through the API like a manager would: either system role keys or a custom
 * role made from `permissions`. Completes two-step enrolment when the role requires it.
 */
export async function staffWith(
  t: TestApp,
  s: SeededLab,
  opts: { roleKeys?: string[]; permissions?: string[]; branchIds?: string[]; branchScoped?: boolean },
): Promise<{ c: HostClient; id: string }> {
  const roles = (await s.owner.get('/api/v1/roles')).body as { id: string; key: string }[];
  const roleIds = (opts.roleKeys ?? []).map((k) => roles.find((r) => r.key === k)!.id);
  if (opts.permissions) {
    const r = await s.owner.post('/api/v1/roles', { nameAr: `دور ${randomInt(1e9)}`, nameEn: `Role ${randomInt(1e9)}`, branchScoped: opts.branchScoped ?? false, permissions: opts.permissions });
    if (r.status !== 201) throw new Error(`role: ${JSON.stringify(r.body)}`);
    roleIds.push(r.body.id);
  }
  const phone = `010${String(randomInt(1e8)).padStart(8, '0')}`;
  const u = await s.owner.post('/api/v1/staff', { fullNameAr: 'موظف اختبار', phone, branchIds: opts.branchIds ?? [s.branchA], roles: roleIds.map((roleId) => ({ roleId })) });
  if (u.status !== 201) throw new Error(`staff: ${JSON.stringify(u.body)}`);
  const token = (u.body.setup.link as string).split('#t=')[1]!;
  await new HostClient(t.app, s.lab.host).post('/api/v1/auth/staff/password-setup', { token, password: 'staff password long' });
  const { c } = await staffSignIn(t, s.lab.host, phone, 'staff password long');
  return { c, id: u.body.id };
}
