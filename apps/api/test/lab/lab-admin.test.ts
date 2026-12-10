import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RbacService } from '../../src/rbac/rbac.service.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { outbox } from '../helpers/registration.js';
import { staffSignIn } from '../helpers/staff.js';
import { seedBranch, seedStaff, seedTenant, type SeededTenant } from '../helpers/tenants.js';

const OWNER_PW = 'owner password long';

/** A lab with an owner (roles assigned as on approval), two branches and plan limits set by override. */
async function seedLab(t: TestApp, limits: { branches: number; users: number }) {
  const lab = await seedTenant(t.platformDb);
  const owner = await seedStaff(t.platformDb, lab.id, { email: `owner@${lab.slug}.test`, password: OWNER_PW, isOwner: true });
  await t.app.get(RbacService).assignOwners(lab.id);
  const a = await seedBranch(t.platformDb, lab.id, 'A');
  const b = await seedBranch(t.platformDb, lab.id, 'B');
  for (const [featureKey, n] of [['limit.branches', limits.branches], ['limit.users', limits.users]] as const) {
    await t.platformDb.tenantEntitlementOverride.create({ data: { tenantId: lab.id, featureKey, enabled: true, limitValue: BigInt(n), reason: 'test' } });
  }
  return { lab, owner, a, b };
}

const roleId = async (c: HostClient, key: string): Promise<string> => {
  const roles = (await c.get('/api/v1/roles')).body as { id: string; key: string }[];
  const r = roles.find((x) => x.key === key);
  if (!r) throw new Error(`no role ${key}`);
  return r.id;
};

/** Opens the setup link like the employee would and chooses a password. */
async function acceptLink(host: string, t: TestApp, url: string, password: string) {
  const token = url.split('#t=')[1]!;
  const c = new HostClient(t.app, host);
  return { check: await c.post('/api/v1/auth/staff/password-setup/check', { token }), set: await c.post('/api/v1/auth/staff/password-setup', { token, password }), token, c };
}

describe('lab administration: branches, staff and roles', () => {
  let t: TestApp;
  let lab: SeededTenant;
  let other: SeededTenant;
  let branchA: string;
  let branchB: string;
  let owner: HostClient;
  let ownerSecret: string;

  beforeAll(async () => {
    t = await createTestApp();
    const s = await seedLab(t, { branches: 3, users: 6 });
    lab = s.lab;
    branchA = s.a.id;
    branchB = s.b.id;
    other = (await seedLab(t, { branches: 3, users: 6 })).lab;
  });
  afterAll(() => t.close());

  it('makes the owner turn on two-step verification before the first session', async () => {
    const c = new HostClient(t.app, lab.host);
    const r = await c.post('/api/v1/auth/staff/login', { identifier: `owner@${lab.slug}.test`, password: OWNER_PW });
    expect(r.body.status).toBe('mfa_enrollment_required');
    expect(c.cookies.has('lf_s_at')).toBe(false);
    // the enrolment challenge is not a session
    expect((await c.get('/api/v1/me/context', { Authorization: `Bearer ${r.body.challengeToken}` })).status).toBe(401);

    const signed = await staffSignIn(t, lab.host, `owner@${lab.slug}.test`, OWNER_PW);
    owner = signed.c;
    ownerSecret = signed.secret!;
    const ctx = (await owner.get('/api/v1/me/context')).body;
    expect(ctx.user.mfaEnabled).toBe(true);
    expect(ctx.access.owner).toBe(true);
    expect(ctx.branches.map((b: { code: string }) => b.code).sort()).toEqual(['A', 'B']);
    expect(ctx.lab.slug).toBe(lab.slug);
  });

  it('manages branches within the plan limit, also under parallel requests', async () => {
    const body = { code: 'c-1', nameAr: 'فرع تالت', nameEn: 'Third', addressAr: 'شارع التحرير' };
    const created = await owner.post('/api/v1/branches', body);
    expect(created.status).toBe(201);
    expect(created.body.code).toBe('C-1');
    expect((await owner.post('/api/v1/branches', { ...body, code: 'C-1' })).body.error?.code).toBe('BRANCH_CODE_TAKEN');
    expect((await owner.post('/api/v1/branches', { ...body, code: 'D' })).body.error?.code).toBe('PLAN_LIMIT_REACHED');

    // free one slot, then race three creates for it: exactly one wins
    expect((await owner.post(`/api/v1/branches/${created.body.id}/deactivate`)).status).toBe(204);
    const race = await Promise.all(['E1', 'E2', 'E3'].map((code) => owner.post('/api/v1/branches', { ...body, code })));
    expect(race.map((r) => r.status).sort()).toEqual([201, 402, 402]);
    expect((await owner.post(`/api/v1/branches/${created.body.id}/activate`)).body.error?.code).toBe('PLAN_LIMIT_REACHED');
  });

  it('adds staff with a one-time password link and lets them sign in', async () => {
    const reception = await roleId(owner, 'RECEPTION');
    const r = await owner.post('/api/v1/staff', { fullNameAr: 'منى استقبال', phone: '01022223333', branchIds: [branchA], roles: [{ roleId: reception }] });
    expect(r.status).toBe(201);
    expect(r.body.hasPassword).toBe(false);
    // no email: the manager gets the link to hand over
    expect(r.body.setup.emailed).toBe(false);
    const link = r.body.setup.link as string;
    expect(link).toMatch(new RegExp(`^http://${lab.host}/set-password#t=`));
    // a manager on a non-default port gets a link with that port
    const viaPort = new HostClient(t.app, `${lab.host}:3000`);
    for (const [k, v] of owner.cookies) viaPort.cookies.set(k, v);
    const again = await viaPort.post(`/api/v1/staff/${r.body.id}/setup-link`);
    expect(again.body.link).toMatch(new RegExp(`^http://${lab.host}:3000/set-password#t=`));
    const fresh = again.body.link as string;

    const weak = await acceptLink(lab.host, t, fresh, 'short');
    expect(weak.check.body).toMatchObject({ fullNameAr: 'منى استقبال', login: '***3333', firstTime: true });
    expect(weak.set.body.error?.code).toBe('WEAK_PASSWORD');
    const ok = await acceptLink(lab.host, t, fresh, 'reception password 1');
    expect((await acceptLink(lab.host, t, link, 'reception password 1')).set.body.error?.code).toBe('SETUP_LINK_INVALID');
    expect(ok.set.status).toBe(200);
    // used once only
    expect((await ok.c.post('/api/v1/auth/staff/password-setup', { token: ok.token, password: 'another password 2' })).body.error?.code).toBe('SETUP_LINK_INVALID');
    // and only on its own lab
    expect((await new HostClient(t.app, other.host).post('/api/v1/auth/staff/password-setup/check', { token: ok.token })).body.error?.code).toBe('SETUP_LINK_INVALID');

    const { c } = await staffSignIn(t, lab.host, '01022223333', 'reception password 1');
    const ctx = (await c.get('/api/v1/me/context')).body;
    expect(ctx.access.owner).toBe(false);
    expect(Object.keys(ctx.access.byBranch)).toEqual([branchA]);
    expect(ctx.branches.map((b: { id: string }) => b.id)).toEqual([branchA]);
    // reception cannot manage staff
    expect((await c.get('/api/v1/staff')).body.error?.code).toBe('PERMISSION_DENIED');
  });

  it('emails the link when the employee has an email, and a new link cancels the old one', async () => {
    const reception = await roleId(owner, 'RECEPTION');
    const r = await owner.post('/api/v1/staff', { fullNameAr: 'سارة', email: 'Sara@Example.test', branchIds: [branchB], roles: [{ roleId: reception }] });
    expect(r.status).toBe(201);
    expect(r.body.setup).toMatchObject({ emailed: true, link: null });
    const first = outbox(t).filter((m) => m.to === 'sara@example.test').at(-1)!.text.match(/http\S+/)![0];
    expect((await owner.post(`/api/v1/staff/${r.body.id}/setup-link`)).body.emailed).toBe(true);
    expect((await acceptLink(lab.host, t, first, 'sara password 123')).set.body.error?.code).toBe('SETUP_LINK_INVALID');
    const second = outbox(t).filter((m) => m.to === 'sara@example.test').at(-1)!.text.match(/http\S+/)![0];
    expect((await acceptLink(lab.host, t, second, 'sara password 123')).set.status).toBe(200);
    expect((await owner.post('/api/v1/staff', { fullNameAr: 'تاني', email: 'sara@example.test', branchIds: [branchB], roles: [{ roleId: reception }] })).body.error?.code).toBe(
      'STAFF_CONTACT_TAKEN',
    );
  });

  describe('a manager limited to branch A', () => {
    let hr: HostClient;
    let hrId: string;
    let hrRole: string;

    beforeAll(async () => {
      const role = await owner.post('/api/v1/roles', {
        nameAr: 'شؤون موظفين فرع',
        nameEn: 'Branch HR',
        branchScoped: true,
        permissions: ['dashboard.view', 'employees.read', 'employees.manage'],
      });
      expect(role.status).toBe(201);
      hrRole = role.body.id;
      const u = await owner.post('/api/v1/staff', { fullNameAr: 'مدير شؤون', phone: '01055556666', branchIds: [branchA], roles: [{ roleId: hrRole }] });
      hrId = u.body.id;
      await acceptLink(lab.host, t, u.body.setup.link, 'hr manager password');
      hr = (await staffSignIn(t, lab.host, '01055556666', 'hr manager password')).c;
    });

    it('sees only staff of branch A', async () => {
      const list = (await hr.get('/api/v1/staff')).body as { fullNameAr: string; branchIds: string[] }[];
      expect(list.length).toBeGreaterThan(0);
      expect(list.every((u) => u.branchIds.includes(branchA))).toBe(true);
      expect(list.some((u) => u.fullNameAr === 'سارة')).toBe(false);
    });

    it('cannot add staff outside branch A or give permissions it does not hold', async () => {
      const reception = await roleId(hr, 'RECEPTION');
      const admin = await roleId(hr, 'LAB_ADMIN');
      const base = { fullNameAr: 'جديد', phone: '01077778888' };
      expect((await hr.post('/api/v1/staff', { ...base, branchIds: [branchB], roles: [{ roleId: hrRole }] })).body.error?.code).toBe('OUT_OF_SCOPE');
      expect((await hr.post('/api/v1/staff', { ...base, branchIds: [branchA], roles: [{ roleId: reception }] })).body.error?.code).toBe('CANNOT_GRANT');
      expect((await hr.post('/api/v1/staff', { ...base, branchIds: [branchA], roles: [{ roleId: admin }] })).body.error?.code).toBe('CANNOT_GRANT');
      expect((await hr.post('/api/v1/staff', { ...base, branchIds: [branchA], roles: [{ roleId: await roleId(hr, 'OWNER') }] })).body.error?.code).toBe('OWNER_IMMUTABLE');
      // the same role it holds, in its own branch, is fine
      expect((await hr.post('/api/v1/staff', { ...base, branchIds: [branchA], roles: [{ roleId: hrRole }] })).status).toBe(201);
    });

    it('cannot change its own access, touch the owner, or manage roles', async () => {
      expect((await hr.patch(`/api/v1/staff/${hrId}`, { branchIds: [branchA, branchB] })).body.error?.code).toBe('SELF_ACCESS_CHANGE');
      const ownerId = (await owner.get('/api/v1/me/context')).body.user.id;
      expect((await hr.post(`/api/v1/staff/${ownerId}/deactivate`)).status).toBe(404); // owner works in no branch: invisible here
      expect((await hr.post('/api/v1/roles', { nameAr: 'دور', nameEn: 'Role', branchScoped: false, permissions: [] })).body.error?.code).toBe('PERMISSION_DENIED');
      expect((await owner.post(`/api/v1/staff/${ownerId}/deactivate`)).body.error?.code).toBe('SELF_DEACTIVATE');
    });

    it('picks up role changes at once, and loses its session when deactivated', async () => {
      expect((await hr.get('/api/v1/branches')).body.error?.code).toBe('PERMISSION_DENIED');
      const r = await owner.put(`/api/v1/roles/${hrRole}`, { permissions: ['dashboard.view', 'employees.read', 'employees.manage', 'branches.read'] });
      expect(r.status).toBe(200);
      const branches = (await hr.get('/api/v1/branches')).body as { id: string }[];
      expect(branches.map((b) => b.id)).toEqual([branchA]);

      expect((await owner.delete(`/api/v1/roles/${hrRole}`)).body.error?.code).toBe('ROLE_IN_USE');
      expect((await owner.post(`/api/v1/staff/${hrId}/deactivate`)).status).toBe(204);
      expect((await hr.get('/api/v1/me/context')).status).toBe(401);
      expect((await new HostClient(t.app, lab.host).post('/api/v1/auth/staff/login', { identifier: '01055556666', password: 'hr manager password' })).status).toBe(401);
    });
  });

  it('protects the owner role and system roles', async () => {
    const ownerRole = await roleId(owner, 'OWNER');
    expect((await owner.put(`/api/v1/roles/${ownerRole}`, { permissions: [] })).body.error?.code).toBe('OWNER_IMMUTABLE');
    expect((await owner.delete(`/api/v1/roles/${await roleId(owner, 'RECEPTION')}`)).body.error?.code).toBe('SYSTEM_ROLE');
    expect((await owner.post('/api/v1/roles', { nameAr: 'x', nameEn: 'Bad', branchScoped: false, permissions: ['not.a.permission'] })).status).toBe(400);
  });

  it('asks for a fresh two-step check before sensitive changes', async () => {
    await t.platformDb.authSession.updateMany({ where: { tenantId: lab.id, revokedAt: null }, data: { mfaVerifiedAt: new Date(Date.now() - 13 * 3600_000) } });
    const r = await owner.post('/api/v1/roles', { nameAr: 'محاسب مساعد', nameEn: 'Assistant accountant', branchScoped: false, permissions: ['finance.view'] });
    expect(r.body.error?.code).toBe('MFA_REQUIRED');
    // signing in again with the code restores it
    owner = (await staffSignIn(t, lab.host, `owner@${lab.slug}.test`, OWNER_PW, ownerSecret)).c;
    expect((await owner.post('/api/v1/roles', { nameAr: 'محاسب مساعد', nameEn: 'Assistant accountant', branchScoped: false, permissions: ['finance.view'] })).status).toBe(201);
  });

  it('keeps each lab to its own staff and roles', async () => {
    const otherOwner = (await staffSignIn(t, other.host, `owner@${other.slug}.test`, OWNER_PW)).c;
    const mine = (await owner.get('/api/v1/staff')).body as { id: string }[];
    const theirs = (await otherOwner.get('/api/v1/staff')).body as { id: string }[];
    expect(theirs.some((u) => mine.some((m) => m.id === u.id))).toBe(false);
    const target = mine.find((u) => u.id !== (theirs[0] as { id: string }).id)!;
    expect((await otherOwner.get(`/api/v1/staff/${target.id}`)).status).toBe(404);
    expect((await otherOwner.post(`/api/v1/staff/${target.id}/deactivate`)).status).toBe(404);
    // a role id from lab 1 cannot be assigned in lab 2
    const foreignRole = await roleId(owner, 'RECEPTION');
    const otherBranch = ((await otherOwner.get('/api/v1/branches')).body as { id: string }[])[0]!.id;
    expect((await otherOwner.post('/api/v1/staff', { fullNameAr: 'x y', phone: '01099990000', branchIds: [otherBranch], roles: [{ roleId: foreignRole }] })).body.error?.code).toBe('ROLE_INVALID');
    // nor a branch of lab 1
    const ownRole = await roleId(otherOwner, 'RECEPTION');
    expect((await otherOwner.post('/api/v1/staff', { fullNameAr: 'x y', phone: '01099990000', branchIds: [branchA], roles: [{ roleId: ownRole }] })).body.error?.code).toBe('BRANCH_INVALID');
    // and lab 1 cookies mean nothing on lab 2
    const stolen = new HostClient(t.app, other.host);
    for (const [k, v] of owner.cookies) stolen.cookies.set(k, v);
    expect((await stolen.get('/api/v1/staff')).status).toBe(401);
  });
});
