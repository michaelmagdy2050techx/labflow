import { randomBytes } from 'node:crypto';
import { CanActivate, createParamDecorator, ExecutionContext, Injectable } from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { AppError } from '../common/app-error.js';
import type { RequestMeta } from '../common/request-meta.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { TokenService } from '../auth/token.service.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';

/**
 * Patient sessions are separate from staff ones: their own opaque token, their own host-only cookie that the
 * browser sends only to /api/v1/portal, and an AuthSession row of type PATIENT so they can be revoked.
 * A staff token means nothing here and a patient token means nothing on staff routes.
 */
export const PATIENT_COOKIE = 'lf_pt';
export const PATIENT_COOKIE_PATH = '/api/v1/portal';
const TTL_S = 14 * 86_400;

export interface PatientPrincipal {
  tenantId: string;
  accountId: string;
  sessionId: string;
  email: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      patient?: PatientPrincipal;
    }
  }
}

@Injectable()
export class PatientSessions {
  constructor(
    private readonly db: TenantDb,
    private readonly tokens: TokenService,
    @InjectEnv() private readonly env: Env,
  ) {}

  async create(tenantId: string, accountId: string, meta: RequestMeta): Promise<{ token: string; expiresAt: Date }> {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + TTL_S * 1000);
    await this.db.tx(tenantId, (db) =>
      db.authSession.create({
        data: { tenantId, subjectType: 'PATIENT', subjectId: accountId, refreshTokenHash: this.tokens.hashRefreshToken(token), expiresAt, ip: meta.ip, userAgent: meta.userAgent },
      }),
    );
    return { token, expiresAt };
  }

  async find(tenantId: string, token: string): Promise<PatientPrincipal | null> {
    return this.db.read(tenantId, async (db) => {
      const s = await db.authSession.findUnique({ where: { refreshTokenHash: this.tokens.hashRefreshToken(token) } });
      if (!s || s.subjectType !== 'PATIENT' || s.tenantId !== tenantId || s.revokedAt || s.expiresAt <= new Date()) return null;
      const account = await db.patientAccount.findUnique({ where: { id: s.subjectId }, select: { id: true, email: true, anonymizedAt: true } });
      if (!account?.email || account.anonymizedAt) return null;
      return { tenantId, accountId: account.id, sessionId: s.id, email: account.email };
    });
  }

  async revoke(tenantId: string, sessionId: string): Promise<void> {
    await this.db.tx(tenantId, (db) => db.authSession.updateMany({ where: { id: sessionId, subjectType: 'PATIENT', revokedAt: null }, data: { revokedAt: new Date() } }));
  }

  private base(): CookieOptions {
    return { httpOnly: true, secure: this.env.COOKIE_SECURE, sameSite: 'lax', path: PATIENT_COOKIE_PATH };
  }

  setCookie(res: Response, token: string, expiresAt: Date): void {
    res.cookie(PATIENT_COOKIE, token, { ...this.base(), expires: expiresAt });
  }

  clearCookie(res: Response): void {
    res.clearCookie(PATIENT_COOKIE, this.base());
  }
}

/** Requires a signed-in patient of the lab this host belongs to. */
@Injectable()
export class PatientGuard implements CanActivate {
  constructor(private readonly sessions: PatientSessions) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const token: unknown = req.cookies?.[PATIENT_COOKIE];
    const tenantId = RequestContextStore.tenant().id;
    const p = typeof token === 'string' && token.length >= 20 && token.length <= 100 ? await this.sessions.find(tenantId, token) : null;
    if (!p) throw AppError.unauthorized('PATIENT_SIGNED_OUT', 'سجّل دخولك الأول بالإيميل.');
    req.patient = p;
    return true;
  }
}

export const CurrentPatient = createParamDecorator((_: unknown, ctx: ExecutionContext): PatientPrincipal => {
  const p = ctx.switchToHttp().getRequest<Request>().patient;
  if (!p) throw AppError.unauthorized('PATIENT_SIGNED_OUT', 'سجّل دخولك الأول بالإيميل.');
  return p;
});
