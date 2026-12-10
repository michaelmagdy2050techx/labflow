import { Injectable } from '@nestjs/common';
import { AppError } from '../common/app-error.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { newTotpSecret, otpauthUri, verifyTotp } from '../crypto/totp.js';
import { RedisService } from '../redis/redis.module.js';
import type { AuthKind } from './auth.types.js';

const ENROLL_TTL = 600;
const badCode = (): AppError => AppError.badRequest('MFA_CODE_INVALID', 'الكود غلط أو انتهى. جرب الكود اللي ظاهر دلوقتي في التطبيق.');

/** TOTP enrolment and verification shared by platform users and lab staff. */
@Injectable()
export class MfaService {
  constructor(
    private readonly redis: RedisService,
    private readonly rateLimit: RateLimitService,
  ) {}

  /** Starts enrolment: the plain secret is shown once and kept server-side only until confirmed. */
  async startEnrollment(key: string, account: string, issuer: string): Promise<{ secret: string; otpauthUri: string }> {
    const secret = newTotpSecret();
    await this.redis.set(`mfa-enroll:${key}`, secret, 'EX', ENROLL_TTL);
    return { secret, otpauthUri: otpauthUri(secret, account, issuer) };
  }

  /** Returns the confirmed secret (caller encrypts and stores it). */
  async confirmEnrollment(key: string, subject: string, kind: AuthKind, code: string): Promise<string> {
    await this.rateLimit.consume(`mfa-enroll:${key}`, 5, ENROLL_TTL);
    const secret = await this.redis.get(`mfa-enroll:${key}`);
    if (!secret) throw AppError.badRequest('MFA_ENROLLMENT_EXPIRED', 'انتهى وقت التفعيل. ابدأ من الأول.');
    await this.check(secret, subject, kind, code);
    await this.redis.del(`mfa-enroll:${key}`);
    return secret;
  }

  /** Verifies a code; each code works once (replay within its 90 s window is refused). */
  async check(secret: string, subject: string, kind: AuthKind, code: string): Promise<void> {
    const counter = verifyTotp(secret, code);
    if (counter === null) throw badCode();
    const fresh = await this.redis.set(`totp-used:${kind}:${subject}:${counter}`, '1', 'EX', 120, 'NX');
    if (fresh !== 'OK') throw badCode();
  }

  /** A challenge token may be used once, with a bounded number of wrong codes. */
  async guardChallenge(jti: string): Promise<void> {
    if (await this.redis.exists(`challenge-used:${jti}`)) throw AppError.unauthorized('CHALLENGE_USED', 'سجل دخول من الأول.');
    await this.rateLimit.consume(`challenge:${jti}`, 5, 600);
  }

  async consumeChallenge(jti: string): Promise<void> {
    const ok = await this.redis.set(`challenge-used:${jti}`, '1', 'EX', 900, 'NX');
    if (ok !== 'OK') throw AppError.unauthorized('CHALLENGE_USED', 'سجل دخول من الأول.');
  }
}
