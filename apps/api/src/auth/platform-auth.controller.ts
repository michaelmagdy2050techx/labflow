import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { AppError } from '../common/app-error.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { verifyPassword } from '../crypto/passwords.js';
import { platformScope, SecretBox } from '../crypto/secret-box.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { PlatformRoute } from '../tenancy/surface.js';
import type { PlatformPrincipal } from './auth.types.js';
import { clearAuthCookies, COOKIES, setAuthCookies } from './cookies.js';
import { CurrentPlatformUser, Public } from './guards.js';
import { MfaService } from './mfa.service.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';

const LoginBody = z.object({ email: z.email().max(200).transform((v) => v.toLowerCase()), password: z.string().min(1).max(200) }).strict();
const ChallengeBody = z.object({ challengeToken: z.string().min(1).max(2000) }).strict();
const CodeBody = ChallengeBody.extend({ code: z.string().regex(/^\d{6}$/, 'الكود 6 أرقام') }).strict();

const SCOPE = { kind: 'platform' } as const;
const badCredentials = (): AppError => AppError.unauthorized('INVALID_CREDENTIALS', 'الإيميل أو كلمة السر غلط');

/**
 * Platform console sign-in. MFA is mandatory for every platform user (docs/11 §2):
 * password → (first time) TOTP enrolment → TOTP verification → session.
 */
@ApiTags('platform-auth')
@PlatformRoute()
@Controller('v1/platform/auth')
export class PlatformAuthController {
  constructor(
    private readonly db: PlatformDb,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
    private readonly mfa: MfaService,
    private readonly box: SecretBox,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    @InjectEnv() private readonly env: Env,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body(new ZodPipe(LoginBody)) body: z.infer<typeof LoginBody>, @Meta() meta: RequestMeta) {
    await this.rateLimit.consume(`login:platform:ip:${meta.ip}`, 30, 900);
    await this.rateLimit.consume(`login:platform:id:${body.email}`, 10, 900);
    const user = await this.db.platformUser.findUnique({ where: { email: body.email } });
    const ok = await verifyPassword(user?.passwordHash, body.password);
    if (!user || !ok || !user.isActive) {
      await this.audit.platform({ platformUserId: user?.id ?? null, action: 'auth.login_failed', meta });
      throw badCredentials();
    }
    const purpose = user.mfaEnabled ? 'mfa_verify' : 'mfa_enroll';
    const challengeToken = await this.tokens.signChallenge({ sub: user.id, kind: 'platform', tid: null, purpose });
    return { status: user.mfaEnabled ? 'mfa_required' : 'mfa_enrollment_required', challengeToken };
  }

  @Public()
  @Post('mfa/enroll')
  @HttpCode(200)
  async enroll(@Body(new ZodPipe(ChallengeBody)) body: z.infer<typeof ChallengeBody>) {
    const c = await this.challenge(body.challengeToken, 'mfa_enroll');
    const user = await this.db.platformUser.findUniqueOrThrow({ where: { id: c.sub }, select: { email: true } });
    return this.mfa.startEnrollment(c.jti, user.email, 'LabFlow Console');
  }

  @Public()
  @Post('mfa/enroll/confirm')
  @HttpCode(200)
  async confirmEnroll(@Body(new ZodPipe(CodeBody)) body: z.infer<typeof CodeBody>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const c = await this.challenge(body.challengeToken, 'mfa_enroll');
    const secret = await this.mfa.confirmEnrollment(c.jti, c.sub, 'platform', body.code);
    await this.mfa.consumeChallenge(c.jti);
    await this.db.platformUser.update({ where: { id: c.sub }, data: { mfaEnabled: true, mfaSecretEnc: this.box.seal(secret, platformScope) } });
    await this.audit.platform({ platformUserId: c.sub, action: 'auth.mfa_enrolled', meta });
    return this.signIn(c.sub, meta, res);
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(200)
  async verify(@Body(new ZodPipe(CodeBody)) body: z.infer<typeof CodeBody>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const c = await this.challenge(body.challengeToken, 'mfa_verify');
    await this.mfa.guardChallenge(c.jti);
    const user = await this.db.platformUser.findUnique({ where: { id: c.sub } });
    if (!user?.isActive || !user.mfaSecretEnc) throw badCredentials();
    try {
      await this.mfa.check(this.box.open(user.mfaSecretEnc, platformScope), user.id, 'platform', body.code);
    } catch (e) {
      await this.audit.platform({ platformUserId: user.id, action: 'auth.mfa_failed', meta });
      throw e;
    }
    await this.mfa.consumeChallenge(c.jti);
    return this.signIn(user.id, meta, res);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const token: unknown = req.cookies?.[COOKIES.platform.refresh];
    if (typeof token !== 'string' || !token) throw AppError.unauthorized('SESSION_INVALID', 'الجلسة انتهت. سجل دخول تاني.');
    try {
      const t = await this.sessions.rotate(SCOPE, token, meta);
      setAuthCookies(res, this.env, 'platform', t);
      return { status: 'ok' };
    } catch (e) {
      clearAuthCookies(res, this.env, 'platform');
      throw e;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const token: unknown = req.cookies?.[COOKIES.platform.refresh];
    if (typeof token === 'string' && token) await this.sessions.revokeByToken(SCOPE, token);
    clearAuthCookies(res, this.env, 'platform');
  }

  @Get('me')
  async me(@CurrentPlatformUser() p: PlatformPrincipal) {
    const u = await this.db.platformUser.findUniqueOrThrow({ where: { id: p.platformUserId }, select: { id: true, email: true, fullName: true, role: true } });
    return u;
  }

  private async challenge(token: string, purpose: 'mfa_verify' | 'mfa_enroll') {
    const c = await this.tokens.verifyChallenge(token, 'platform');
    if (!c || c.tid !== null || c.purpose !== purpose) throw AppError.unauthorized('CHALLENGE_INVALID', 'سجل دخول من الأول.');
    return c;
  }

  private async signIn(userId: string, meta: RequestMeta, res: Response) {
    const t = await this.sessions.create(SCOPE, userId, meta, { mfaVerified: true });
    await this.db.platformUser.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
    await this.audit.platform({ platformUserId: userId, action: 'auth.login', meta });
    setAuthCookies(res, this.env, 'platform', t);
    return { status: 'ok' };
  }
}
