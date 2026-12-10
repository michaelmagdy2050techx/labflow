import { counterAt, totpAt } from '../../src/crypto/totp.js';
import type { TestApp } from './app.js';
import { HostClient } from './http.js';

const used = new Map<string, number>();
/** Secrets of accounts enrolled through this helper, so a later sign-in can answer the code. */
const known = new Map<string, string>();

/** A TOTP code not used before for this secret (each code works once). */
export function freshCode(secret: string): string {
  const next = Math.max(counterAt(Date.now()) - 1, (used.get(secret) ?? -Infinity) + 1);
  used.set(secret, next);
  return totpAt(secret, next);
}

/**
 * Signs in like the dashboard does, completing two-step enrolment when the account must have it.
 * Returns the client and the TOTP secret (when MFA is on).
 */
export async function staffSignIn(t: TestApp, host: string, identifier: string, password: string, secret?: string): Promise<{ c: HostClient; secret?: string }> {
  const c = new HostClient(t.app, host);
  const r = await c.post('/api/v1/auth/staff/login', { identifier, password });
  if (r.status !== 200) throw new Error(`login failed ${r.status}: ${JSON.stringify(r.body)}`);
  if (r.body.status === 'ok') return { c };
  const challengeToken = r.body.challengeToken as string;
  if (r.body.status === 'mfa_required') {
    secret ??= known.get(`${host}|${identifier}`);
    if (!secret) throw new Error('mfa_required but no secret');
    const v = await c.post('/api/v1/auth/staff/mfa/verify', { challengeToken, code: freshCode(secret) });
    if (v.status !== 200) throw new Error(`mfa verify failed: ${JSON.stringify(v.body)}`);
    return { c, secret };
  }
  const start = await c.post('/api/v1/auth/staff/mfa/required-enroll', { challengeToken });
  const s = start.body.secret as string;
  const done = await c.post('/api/v1/auth/staff/mfa/required-enroll/confirm', { challengeToken, code: freshCode(s) });
  if (done.status !== 200) throw new Error(`enrol failed: ${JSON.stringify(done.body)}`);
  known.set(`${host}|${identifier}`, s);
  return { c, secret: s };
}
