import { counterAt, totpAt } from '../../src/crypto/totp.js';
import type { PlatformRole } from '../../src/generated/prisma/enums.js';
import type { TestApp } from './app.js';
import { HostClient } from './http.js';
import { seedPlatformUser } from './tenants.js';

let n = 0;

/** A signed-in console client (enrols TOTP through the real API). */
export async function platformClient(t: TestApp, role: PlatformRole = 'SUPER_ADMIN'): Promise<HostClient> {
  const email = `ops${++n}-${Date.now()}@platform.test`;
  const user = await seedPlatformUser(t.platformDb, email, 'platform password 123');
  if (role !== 'SUPER_ADMIN') await t.platformDb.platformUser.update({ where: { id: user.id }, data: { role } });
  const c = new HostClient(t.app, 'console.lab.test');
  const login = await c.post('/api/v1/platform/auth/login', { email, password: 'platform password 123' });
  const start = await c.post('/api/v1/platform/auth/mfa/enroll', { challengeToken: login.body.challengeToken });
  const ok = await c.post('/api/v1/platform/auth/mfa/enroll/confirm', { challengeToken: login.body.challengeToken, code: totpAt(start.body.secret, counterAt(Date.now())) });
  if (ok.status !== 200) throw new Error(`platform sign-in failed: ${JSON.stringify(ok.body)}`);
  return c;
}
