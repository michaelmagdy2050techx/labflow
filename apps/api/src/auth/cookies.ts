import type { CookieOptions, Response } from 'express';
import type { Env } from '../config/env.js';
import type { AuthKind } from './auth.types.js';

/**
 * Host-only cookies (no Domain attribute): a session on one lab's host is never sent to another lab,
 * and the platform console cookies never reach tenant hosts.
 */
export const COOKIES = {
  platform: { access: 'lf_p_at', refresh: 'lf_p_rt' },
  staff: { access: 'lf_s_at', refresh: 'lf_s_rt' },
} as const;

/** The refresh token is only ever sent to its own auth endpoints. */
export const REFRESH_PATH: Record<AuthKind, string> = {
  platform: '/api/v1/platform/auth',
  staff: '/api/v1/auth/staff',
};

const base = (env: Env): CookieOptions => ({ httpOnly: true, secure: env.COOKIE_SECURE, sameSite: 'lax' });

export function setAuthCookies(res: Response, env: Env, kind: AuthKind, t: { accessToken: string; refreshToken: string; refreshExpiresAt: Date }): void {
  res.cookie(COOKIES[kind].access, t.accessToken, { ...base(env), path: '/', maxAge: env.JWT_ACCESS_TTL_SECONDS * 1000 });
  res.cookie(COOKIES[kind].refresh, t.refreshToken, { ...base(env), path: REFRESH_PATH[kind], expires: t.refreshExpiresAt });
}

export function clearAuthCookies(res: Response, env: Env, kind: AuthKind): void {
  res.clearCookie(COOKIES[kind].access, { ...base(env), path: '/' });
  res.clearCookie(COOKIES[kind].refresh, { ...base(env), path: REFRESH_PATH[kind] });
}
