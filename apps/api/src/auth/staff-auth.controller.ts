import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { AppError } from '../common/app-error.js';
import { normalizePhone } from '../common/phone.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { verifyPassword } from '../crypto/passwords.js';
import { SecretBox, tenantScope } from '../crypto/secret-box.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { AllowInactiveTenant, TenantRoute } from '../tenancy/surface.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import type { StaffPrincipal } from './auth.types.js';
import { clearAuthCookies, COOKIES, setAuthCookies } from './cookies.js';
import { CurrentStaff, Public } from './guards.js';
import { RbacService } from '../rbac/rbac.service.js';
import { MfaService } from './mfa.service.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';

const LoginBody = z.object({ identifier: z.string().trim().min(3).max(200), password: z.string().min(1).max(200) }).strict();
const CodeBody = z.object({ challengeToken: z.string().min(1).max(2000), code: z.string().regex(/^\d{6}$/, 'الكود 6 أرقام') }).strict();
const ChallengeBody = z.object({ challengeToken: z.string().min(1).max(2000) }).strict();
const EnrollConfirmBody = z.object({ code: z.string().regex(/^\d{6}$/, 'الكود 6 أرقام') }).strict();

const badCredentials = (): AppError => AppError.unauthorized('INVALID_CREDENTIALS', 'بيانات الدخول غلط');
const scopeOf = (tenantId: string) => ({ kind: 'staff', tenantId }) as const;

/**
 * Lab staff sign-in on the lab's own host. Accounts exist per lab: no login crosses tenants.
 * Allowed while the lab is suspended, so staff can see why, pay and export their data.
 */
@ApiTags('staff-auth')
@TenantRoute()
@AllowInactiveTenant()
@Controller('v1/auth/staff')
export class StaffAuthController {
  constructor(
    private readonly db: TenantDb,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
    private readonly mfa: MfaService,
    private readonly rbac: RbacService,
    private readonly box: SecretBox,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    @InjectEnv() private readonly env: Env,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body(new ZodPipe(LoginBody)) body: z.infer<typeof LoginBody>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const tenantId = RequestContextStore.tenant().id;
    const identifier = body.identifier.includes('@') ? body.identifier.toLowerCase() : normalizePhone(body.identifier);
    await this.rateLimit.consume(`login:staff:${tenantId}:ip:${meta.ip}`, 30, 900);
    await this.rateLimit.consume(`login:staff:${tenantId}:id:${identifier ?? body.identifier}`, 10, 900);

    const user = identifier
      ? await this.db.read(tenantId, (db) => db.user.findFirst({ where: identifier.includes('@') ? { email: identifier } : { phone: identifier } }))
      : null;
    const ok = await verifyPassword(user?.passwordHash, body.password);
    if (!user || !ok || !user.isActive) {
      await this.audit.record(tenantId, { actorType: user ? 'STAFF' : 'ANONYMOUS', actorId: user?.id ?? null, action: 'auth.login_failed', entityType: 'User', entityId: user?.id ?? null, meta });
      throw badCredentials();
    }
    if (user.mfaEnabled) {
      const challengeToken = await this.tokens.signChallenge({ sub: user.id, kind: 'staff', tid: tenantId, purpose: 'mfa_verify' });
      return { status: 'mfa_required', challengeToken };
    }
    // Owners and holders of management roles must turn on two-step verification before their first session (docs/09).
    if ((await this.rbac.forUser(tenantId, user.id)).requiresMfa) {
      const challengeToken = await this.tokens.signChallenge({ sub: user.id, kind: 'staff', tid: tenantId, purpose: 'mfa_enroll' });
      return { status: 'mfa_enrollment_required', challengeToken };
    }
    return this.signIn(tenantId, user.id, meta, res, false);
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(200)
  async verify(@Body(new ZodPipe(CodeBody)) body: z.infer<typeof CodeBody>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const tenantId = RequestContextStore.tenant().id;
    const c = await this.tokens.verifyChallenge(body.challengeToken, 'staff');
    if (!c || c.tid !== tenantId || c.purpose !== 'mfa_verify') throw AppError.unauthorized('CHALLENGE_INVALID', 'سجل دخول من الأول.');
    await this.mfa.guardChallenge(c.jti);
    const user = await this.db.read(tenantId, (db) => db.user.findUnique({ where: { id: c.sub } }));
    if (!user?.isActive || !user.mfaSecretEnc) throw badCredentials();
    try {
      await this.mfa.check(this.box.open(user.mfaSecretEnc, tenantScope(tenantId)), user.id, 'staff', body.code);
    } catch (e) {
      await this.audit.record(tenantId, { actorType: 'STAFF', actorId: user.id, action: 'auth.mfa_failed', entityType: 'User', entityId: user.id, meta });
      throw e;
    }
    await this.mfa.consumeChallenge(c.jti);
    return this.signIn(tenantId, user.id, meta, res, true);
  }

  /** Enrolment demanded at sign-in (status mfa_enrollment_required): start with the challenge token. */
  @Public()
  @Post('mfa/required-enroll')
  @HttpCode(200)
  async requiredEnroll(@Body(new ZodPipe(ChallengeBody)) body: z.infer<typeof ChallengeBody>) {
    const tenantId = RequestContextStore.tenant().id;
    const c = await this.enrollChallenge(body.challengeToken, tenantId);
    const user = await this.db.read(tenantId, (db) => db.user.findUniqueOrThrow({ where: { id: c.sub }, select: { email: true, phone: true } }));
    const profile = await this.db.read(tenantId, (db) => db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { nameEn: true } }));
    return this.mfa.startEnrollment(`staff-ch:${c.jti}`, user.email ?? user.phone ?? c.sub, profile.nameEn);
  }

  @Public()
  @Post('mfa/required-enroll/confirm')
  @HttpCode(200)
  async requiredEnrollConfirm(@Body(new ZodPipe(CodeBody)) body: z.infer<typeof CodeBody>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const tenantId = RequestContextStore.tenant().id;
    const c = await this.enrollChallenge(body.challengeToken, tenantId);
    const secret = await this.mfa.confirmEnrollment(`staff-ch:${c.jti}`, c.sub, 'staff', body.code);
    await this.mfa.consumeChallenge(c.jti);
    await this.db.tx(tenantId, async (db) => {
      await db.user.update({ where: { id: c.sub }, data: { mfaEnabled: true, mfaSecretEnc: this.box.seal(secret, tenantScope(tenantId)) } });
      await this.audit.record(tenantId, { actorType: 'STAFF', actorId: c.sub, action: 'auth.mfa_enrolled', entityType: 'User', entityId: c.sub, meta }, db);
    });
    return this.signIn(tenantId, c.sub, meta, res, true);
  }

  private async enrollChallenge(token: string, tenantId: string) {
    const c = await this.tokens.verifyChallenge(token, 'staff');
    if (!c || c.tid !== tenantId || c.purpose !== 'mfa_enroll') throw AppError.unauthorized('CHALLENGE_INVALID', 'سجل دخول من الأول.');
    const user = await this.db.read(tenantId, (db) => db.user.findUnique({ where: { id: c.sub }, select: { isActive: true, mfaEnabled: true } }));
    if (!user?.isActive) throw badCredentials();
    if (user.mfaEnabled) throw AppError.unauthorized('CHALLENGE_INVALID', 'سجل دخول من الأول.');
    return c;
  }

  /** Signed-in staff turn on TOTP for their own account. */
  @Post('mfa/enroll')
  @HttpCode(200)
  async enroll(@CurrentStaff() p: StaffPrincipal) {
    const user = await this.db.read(p.tenantId, (db) => db.user.findUniqueOrThrow({ where: { id: p.userId }, select: { email: true, phone: true, mfaEnabled: true } }));
    if (user.mfaEnabled) throw AppError.conflict('MFA_ALREADY_ENABLED', 'التحقق بخطوتين مفعّل بالفعل');
    const profile = await this.db.read(p.tenantId, (db) => db.tenant.findUniqueOrThrow({ where: { id: p.tenantId }, select: { nameEn: true } }));
    return this.mfa.startEnrollment(`staff:${p.sessionId}`, user.email ?? user.phone ?? p.userId, profile.nameEn);
  }

  @Post('mfa/enroll/confirm')
  @HttpCode(200)
  async confirmEnroll(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(EnrollConfirmBody)) body: z.infer<typeof EnrollConfirmBody>, @Meta() meta: RequestMeta) {
    const secret = await this.mfa.confirmEnrollment(`staff:${p.sessionId}`, p.userId, 'staff', body.code);
    await this.db.tx(p.tenantId, async (db) => {
      await db.user.update({ where: { id: p.userId }, data: { mfaEnabled: true, mfaSecretEnc: this.box.seal(secret, tenantScope(p.tenantId)) } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'auth.mfa_enrolled', entityType: 'User', entityId: p.userId, meta }, db);
    });
    await this.sessions.markMfaVerified(scopeOf(p.tenantId), p.sessionId);
    return { status: 'ok' };
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const tenantId = RequestContextStore.tenant().id;
    const token: unknown = req.cookies?.[COOKIES.staff.refresh];
    if (typeof token !== 'string' || !token) throw AppError.unauthorized('SESSION_INVALID', 'الجلسة انتهت. سجل دخول تاني.');
    try {
      const t = await this.sessions.rotate(scopeOf(tenantId), token, meta);
      setAuthCookies(res, this.env, 'staff', t);
      return { status: 'ok' };
    } catch (e) {
      clearAuthCookies(res, this.env, 'staff');
      throw e;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const tenantId = RequestContextStore.tenant().id;
    const token: unknown = req.cookies?.[COOKIES.staff.refresh];
    if (typeof token === 'string' && token) await this.sessions.revokeByToken(scopeOf(tenantId), token);
    clearAuthCookies(res, this.env, 'staff');
  }

  @Get('me')
  async me(@CurrentStaff() p: StaffPrincipal) {
    const u = await this.db.read(p.tenantId, (db) =>
      db.user.findUniqueOrThrow({ where: { id: p.userId }, select: { id: true, fullNameAr: true, fullNameEn: true, email: true, phone: true, locale: true, isOwner: true, mfaEnabled: true } }),
    );
    return { ...u, mfaVerified: p.mfaVerified };
  }

  private async signIn(tenantId: string, userId: string, meta: RequestMeta, res: Response, mfaVerified: boolean) {
    const t = await this.sessions.create(scopeOf(tenantId), userId, meta, { mfaVerified });
    await this.db.tx(tenantId, async (db) => {
      await db.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
      await this.audit.record(tenantId, { actorType: 'STAFF', actorId: userId, action: 'auth.login', entityType: 'User', entityId: userId, metadata: { mfa: mfaVerified }, meta }, db);
    });
    setAuthCookies(res, this.env, 'staff', t);
    return { status: 'ok' };
  }
}
