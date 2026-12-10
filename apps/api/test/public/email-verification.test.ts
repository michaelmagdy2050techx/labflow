import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { platformClient } from '../helpers/platform.js';
import { emailCode, outbox } from '../helpers/registration.js';

const PLAN = `EV_${Date.now() % 100000}`;
let n = 0;

describe('lab registration requires the owner email to be verified', () => {
  let t: TestApp;
  let site: HostClient;

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await platformClient(t);
    const plan = await admin.post('/api/v1/platform/plans', { code: PLAN, nameAr: 'باقة', nameEn: 'Plan', trialDays: 14, isPublic: true, isActive: true, sortOrder: 1 });
    expect(plan.status).toBe(201);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    site = new HostClient(t.app, 'lab.test');
    const keys = await t.redis.keys('rl:*');
    if (keys.length) await t.redis.del(...keys);
  });

  const application = (email: string, verification: { id: string; code: string }) => {
    const slug = `ev${Date.now() % 100000}${++n}`;
    return {
      lab: { nameAr: 'معمل', nameEn: 'Lab', legalName: 'Lab LLC', slug, city: 'Cairo', contactEmail: 'c@lab.test', contactPhone: '01012345678' },
      owner: { fullNameAr: 'صاحب المعمل', email, phone: '01098765432', password: 'owner password 123' },
      planCode: PLAN,
      emailVerification: verification,
      acceptTerms: true,
    };
  };
  const register = (body: object) => site.post('/api/v1/public/registrations', body);

  it('emails a 6-digit code and stores only its hash', async () => {
    const { id, code } = await emailCode(t, site, 'Owner1@Example.TEST');
    const mail = outbox(t).at(-1)!;
    expect(mail.to).toBe('owner1@example.test');
    expect(mail.subject).toContain('LabFlow');
    const row = await t.platformDb.otpChallenge.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ purpose: 'REGISTRATION', channel: 'EMAIL', target: 'owner1@example.test', tenantId: null });
    expect(row.codeHash).not.toContain(code);
  });

  it('accepts the right code once, for the email it was sent to', async () => {
    const v = await emailCode(t, site, 'owner2@example.test');
    expect((await register(application('other@example.test', v))).body.error.code).toBe('OTP_INVALID');
    const ok = await register(application('owner2@example.test', v));
    expect(ok.status).toBe(201);
    expect((await register(application('owner2@example.test', v))).body.error.code).toBe('OTP_INVALID');

    const tenant = await t.platformDb.tenant.findFirstOrThrow({ where: { users: { some: { email: 'owner2@example.test' } } }, include: { tenantSettings: true } });
    expect(tenant.tenantSettings.some((s) => s.key === 'registration.ownerEmailVerifiedAt')).toBe(true);
  });

  it('rejects a missing or wrong code, and locks the code after 5 wrong attempts', async () => {
    const { emailVerification: _omit, ...withoutCode } = application('owner3@example.test', { id: '', code: '' });
    expect((await register(withoutCode)).body.error.code).toBe('VALIDATION_ERROR');

    const v = await emailCode(t, site, 'owner3@example.test');
    const wrong = v.code === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) expect((await register(application('owner3@example.test', { ...v, code: wrong }))).body.error.code).toBe('OTP_INVALID');
    // the per-IP registration limit (5/hour) would answer first; clear it to observe the per-code lock
    await t.redis.del(...(await t.redis.keys('rl:registration:*')));
    expect((await register(application('owner3@example.test', v))).body.error.code).toBe('OTP_TOO_MANY_ATTEMPTS');
  });

  it('rejects an expired code', async () => {
    const v = await emailCode(t, site, 'owner4@example.test');
    await t.platformDb.otpChallenge.update({ where: { id: v.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await register(application('owner4@example.test', v))).body.error.code).toBe('OTP_INVALID');
  });

  it('does not burn the code when the application fails for another reason', async () => {
    const v = await emailCode(t, site, 'owner5@example.test');
    const weak = application('owner5@example.test', v);
    weak.owner.password = 'short';
    expect((await register(weak)).body.error.code).toBe('WEAK_PASSWORD');
    expect((await register(application('owner5@example.test', v))).status).toBe(201);
  });

  it('limits how often a code can be requested for one email', async () => {
    for (let i = 0; i < 3; i++) expect((await site.post('/api/v1/public/registrations/email-verification', { email: 'owner6@example.test' })).status).toBe(201);
    const r = await site.post('/api/v1/public/registrations/email-verification', { email: 'owner6@example.test' });
    expect(r.status).toBe(429);
  });

  it('is only served on the marketing host', async () => {
    const r = await new HostClient(t.app, 'console.lab.test').post('/api/v1/public/registrations/email-verification', { email: 'x@example.test' });
    expect(r.status).toBe(404);
  });
});
