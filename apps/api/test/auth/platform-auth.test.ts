import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { counterAt, totpAt } from '../../src/crypto/totp.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { seedPlatformUser, seedTenant } from '../helpers/tenants.js';

const PLATFORM = 'console.lab.test';
const EMAIL = 'ops@platform.test';
const PASSWORD = 'a long platform password';

describe('platform console sign-in (MFA mandatory)', () => {
  let t: TestApp;
  let secret: string;
  const consoleClient = () => new HostClient(t.app, PLATFORM);
  const code = (offset = 0) => totpAt(secret, counterAt(Date.now()) + offset);

  beforeAll(async () => {
    t = await createTestApp();
    await seedPlatformUser(t.platformDb, EMAIL, PASSWORD);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.redis.flushdb();
  });

  async function enrolledSession(c: HostClient): Promise<void> {
    const login = await c.post('/api/v1/platform/auth/login', { email: EMAIL, password: PASSWORD });
    expect(login.body.status).toBe('mfa_required');
    const ok = await c.post('/api/v1/platform/auth/mfa/verify', { challengeToken: login.body.challengeToken, code: code() });
    expect(ok.status).toBe(200);
  }

  it('rejects a wrong password without saying which part was wrong, and audits it', async () => {
    const r = await consoleClient().post('/api/v1/platform/auth/login', { email: EMAIL, password: 'wrong password' });
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('INVALID_CREDENTIALS');
    const unknown = await consoleClient().post('/api/v1/platform/auth/login', { email: 'nobody@x.test', password: 'wrong password' });
    expect(unknown.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(await t.platformDb.platformAuditLog.count({ where: { action: 'auth.login_failed' } })).toBeGreaterThanOrEqual(2);
  });

  it('requires TOTP enrolment on first sign-in and issues no session before it', async () => {
    const c = consoleClient();
    const login = await c.post('/api/v1/platform/auth/login', { email: EMAIL, password: PASSWORD });
    expect(login.body.status).toBe('mfa_enrollment_required');
    expect(c.cookies.has('lf_p_at')).toBe(false);
    expect((await c.get('/api/v1/platform/auth/me')).status).toBe(401);

    const start = await c.post('/api/v1/platform/auth/mfa/enroll', { challengeToken: login.body.challengeToken });
    expect(start.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    secret = start.body.secret;

    const bad = await c.post('/api/v1/platform/auth/mfa/enroll/confirm', { challengeToken: login.body.challengeToken, code: code() === '000000' ? '111111' : '000000' });
    expect(bad.status).toBe(400);
    const ok = await c.post('/api/v1/platform/auth/mfa/enroll/confirm', { challengeToken: login.body.challengeToken, code: code() });
    expect(ok.status).toBe(200);
    const me = await c.get('/api/v1/platform/auth/me');
    expect(me.body.email).toBe(EMAIL);

    const user = await t.platformDb.platformUser.findUniqueOrThrow({ where: { email: EMAIL } });
    expect(user.mfaEnabled).toBe(true);
    expect(user.mfaSecretEnc).not.toContain(secret);
  });

  it('verifies TOTP on later sign-ins; a code and a challenge work only once', async () => {
    const c = consoleClient();
    const login = await c.post('/api/v1/platform/auth/login', { email: EMAIL, password: PASSWORD });
    expect(login.body.status).toBe('mfa_required');
    const valid = new Set([code(-1), code(), code(1)]);
    const wrongCode = ['123456', '654321', '111111', '222222'].find((x) => !valid.has(x))!;
    expect((await c.post('/api/v1/platform/auth/mfa/verify', { challengeToken: login.body.challengeToken, code: wrongCode })).status).toBe(400);
    const used = code(1);
    expect((await c.post('/api/v1/platform/auth/mfa/verify', { challengeToken: login.body.challengeToken, code: used })).status).toBe(200);
    // same challenge again
    const second = await c.post('/api/v1/platform/auth/mfa/verify', { challengeToken: login.body.challengeToken, code: code() });
    expect(second.body.error.code).toBe('CHALLENGE_USED');
    // same code on a fresh challenge (replay)
    const again = await consoleClient().post('/api/v1/platform/auth/login', { email: EMAIL, password: PASSWORD });
    const replay = await consoleClient().post('/api/v1/platform/auth/mfa/verify', { challengeToken: again.body.challengeToken, code: used });
    expect(replay.body.error.code).toBe('MFA_CODE_INVALID');
  });

  it('rotates refresh tokens and revokes everything when an old one is replayed', async () => {
    const c = consoleClient();
    await enrolledSession(c);
    const firstRefresh = c.cookies.get('lf_p_rt')!;
    expect((await c.post('/api/v1/platform/auth/refresh')).status).toBe(200);
    expect(c.cookies.get('lf_p_rt')).not.toBe(firstRefresh);
    expect((await c.get('/api/v1/platform/auth/me')).status).toBe(200);

    const thief = consoleClient();
    thief.cookies.set('lf_p_rt', firstRefresh);
    const stolen = await thief.post('/api/v1/platform/auth/refresh');
    expect(stolen.body.error.code).toBe('SESSION_REUSED');
    // the legitimate, rotated session is revoked too
    expect((await c.get('/api/v1/platform/auth/me')).status).toBe(401);
  });

  it('logs out by revoking the session', async () => {
    const c = consoleClient();
    await enrolledSession(c);
    const access = c.cookies.get('lf_p_at')!;
    expect((await c.post('/api/v1/platform/auth/logout')).status).toBe(204);
    const replay = await consoleClient().get('/api/v1/platform/auth/me', { Authorization: `Bearer ${access}` });
    expect(replay.status).toBe(401);
  });

  it('refuses state-changing requests without the matching CSRF token', async () => {
    const c = consoleClient();
    await c.get('/api/v1/auth/csrf');
    c.csrf = 'not-the-token';
    const r = await c.post('/api/v1/platform/auth/login', { email: EMAIL, password: PASSWORD });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CSRF_INVALID');
  });

  it('rate-limits password guessing per account', async () => {
    const c = consoleClient();
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await c.post('/api/v1/platform/auth/login', { email: EMAIL, password: `guess number ${i}` })).status;
    expect(last).toBe(429);
  });

  it('does not accept a platform token on a lab host', async () => {
    const lab = await seedTenant(t.platformDb);
    const c = consoleClient();
    await enrolledSession(c);
    const token = c.cookies.get('lf_p_at')!;
    const onLab = new HostClient(t.app, lab.host);
    expect((await onLab.get('/api/v1/platform/auth/me', { Authorization: `Bearer ${token}` })).status).toBe(404);
    expect((await onLab.get('/api/v1/auth/staff/me', { Authorization: `Bearer ${token}` })).status).toBe(401);
  });
});
