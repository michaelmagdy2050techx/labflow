import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditService } from '../../src/audit/audit.service.js';
import { counterAt, totpAt } from '../../src/crypto/totp.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { seedStaff, seedTenant, type SeededTenant } from '../helpers/tenants.js';

const SHARED_EMAIL = 'reception@shared.test';

describe('lab staff sign-in', () => {
  let t: TestApp;
  let lab1: SeededTenant;
  let lab2: SeededTenant;
  let lab1User: { id: string };

  beforeAll(async () => {
    t = await createTestApp();
    lab1 = await seedTenant(t.platformDb);
    lab2 = await seedTenant(t.platformDb);
    // the same email exists in both labs as two unrelated accounts with different passwords
    lab1User = await seedStaff(t.platformDb, lab1.id, { email: SHARED_EMAIL, phone: '+201011111111', password: 'lab one password' });
    await seedStaff(t.platformDb, lab2.id, { email: SHARED_EMAIL, password: 'lab two password' });
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.redis.flushdb();
  });

  const signIn = async (host: string, identifier: string, password: string) => {
    const c = new HostClient(t.app, host);
    const r = await c.post('/api/v1/auth/staff/login', { identifier, password });
    return { c, r };
  };

  it('signs in with email or a local phone number on the lab host', async () => {
    const byEmail = await signIn(lab1.host, SHARED_EMAIL.toUpperCase(), 'lab one password');
    expect(byEmail.r.body.status).toBe('ok');
    const me = await byEmail.c.get('/api/v1/auth/staff/me');
    expect(me.body.id).toBe(lab1User.id);
    const byPhone = await signIn(lab1.host, '010 1111 1111', 'lab one password');
    expect(byPhone.r.body.status).toBe('ok');
  });

  it('keeps accounts separate per lab: the other lab password does not work', async () => {
    expect((await signIn(lab1.host, SHARED_EMAIL, 'lab two password')).r.status).toBe(401);
    expect((await signIn(lab2.host, SHARED_EMAIL, 'lab two password')).r.status).toBe(200);
  });

  it('rejects a lab1 session on the lab2 host', async () => {
    const { c } = await signIn(lab1.host, SHARED_EMAIL, 'lab one password');
    const token = c.cookies.get('lf_s_at')!;
    const onLab2 = new HostClient(t.app, lab2.host);
    expect((await onLab2.get('/api/v1/auth/staff/me', { Authorization: `Bearer ${token}` })).status).toBe(401);
    // and its refresh token cannot be rotated there
    onLab2.cookies.set('lf_s_rt', c.cookies.get('lf_s_rt')!);
    expect((await onLab2.post('/api/v1/auth/staff/refresh')).status).toBe(401);
  });

  it('cuts off a deactivated account immediately, including its open session', async () => {
    const temp = await seedStaff(t.platformDb, lab1.id, { email: 'temp@lab1.test', password: 'temporary password' });
    const { c } = await signIn(lab1.host, 'temp@lab1.test', 'temporary password');
    expect((await c.get('/api/v1/auth/staff/me')).status).toBe(200);
    await t.platformDb.user.update({ where: { id: temp.id }, data: { isActive: false } });
    expect((await c.get('/api/v1/auth/staff/me')).status).toBe(401);
    expect((await signIn(lab1.host, 'temp@lab1.test', 'temporary password')).r.status).toBe(401);
  });

  it('lets staff turn on TOTP, then requires it at sign-in', async () => {
    await seedStaff(t.platformDb, lab1.id, { email: 'mfa@lab1.test', password: 'mfa user password' });
    const { c } = await signIn(lab1.host, 'mfa@lab1.test', 'mfa user password');
    const start = await c.post('/api/v1/auth/staff/mfa/enroll');
    const secret = start.body.secret as string;
    expect((await c.post('/api/v1/auth/staff/mfa/enroll/confirm', { code: totpAt(secret, counterAt(Date.now())) })).status).toBe(200);
    expect((await c.get('/api/v1/auth/staff/me')).body.mfaVerified).toBe(true);

    const next = await signIn(lab1.host, 'mfa@lab1.test', 'mfa user password');
    expect(next.r.body.status).toBe('mfa_required');
    expect(next.c.cookies.has('lf_s_at')).toBe(false);
    const ok = await next.c.post('/api/v1/auth/staff/mfa/verify', { challengeToken: next.r.body.challengeToken, code: totpAt(secret, counterAt(Date.now()) + 1) });
    expect(ok.status).toBe(200);

    // a lab1 challenge cannot be completed on lab2
    const again = await signIn(lab1.host, 'mfa@lab1.test', 'mfa user password');
    const cross = await new HostClient(t.app, lab2.host).post('/api/v1/auth/staff/mfa/verify', {
      challengeToken: again.r.body.challengeToken,
      code: totpAt(secret, counterAt(Date.now()) - 1),
    });
    expect(cross.body.error.code).toBe('CHALLENGE_INVALID');
  });

  it('records sign-ins in a hash chain that verifies', async () => {
    await signIn(lab1.host, SHARED_EMAIL, 'wrong password');
    await signIn(lab1.host, SHARED_EMAIL, 'lab one password');
    const audit = t.app.get(AuditService);
    const rows = await t.tenantDb.read(lab1.id, (db) => db.auditLog.findMany({ orderBy: { at: 'asc' } }));
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['auth.login', 'auth.login_failed']));
    expect(rows.every((r) => r.tenantId === lab1.id)).toBe(true);
    expect(await audit.verifyChain(lab1.id)).toBeNull();
    expect(await audit.verifyChain(lab2.id)).toBeNull();
  });
});
