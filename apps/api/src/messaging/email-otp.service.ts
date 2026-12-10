import { createHmac, hkdfSync, randomInt, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { AppError } from '../common/app-error.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { PlatformDb } from '../database/platform-db.service.js';
import type { OtpPurpose } from '../generated/prisma/enums.js';
import { Mailer } from './mailer.js';

const TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;

const subjects: Partial<Record<OtpPurpose, (name: string) => { subject: string; intro: string }>> = {
  REGISTRATION: (name) => ({ subject: `كود تأكيد تسجيل معملك على ${name}`, intro: `ده كود تأكيد الإيميل لتسجيل معملك على ${name}:` }),
};

/**
 * One-time codes sent by email, for flows that have no tenant yet (lab registration).
 * Codes are stored as an HMAC, expire after 10 minutes, allow 5 attempts and can be used once.
 */
@Injectable()
export class EmailOtpService {
  private readonly logger = new Logger(EmailOtpService.name);
  private readonly key: Buffer;

  constructor(
    private readonly db: PlatformDb,
    private readonly mailer: Mailer,
    private readonly rateLimit: RateLimitService,
    @InjectEnv() private readonly env: Env,
  ) {
    this.key = Buffer.from(hkdfSync('sha256', Buffer.from(env.MASTER_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'labflow:otp-code', 32));
  }

  async send(purpose: OtpPurpose, email: string, ip: string | null): Promise<{ verificationId: string; expiresInSeconds: number }> {
    const target = email.trim().toLowerCase();
    await this.rateLimit.consume(`otp-mail:${purpose}:${target}`, 3, 600);
    if (ip) await this.rateLimit.consume(`otp-mail-ip:${ip}`, 10, 3600);
    const tpl = subjects[purpose];
    if (!tpl) throw new Error(`no email template for ${purpose}`);

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const challenge = await this.db.otpChallenge.create({
      data: { target, purpose, channel: 'EMAIL', codeHash: this.hash(code), expiresAt: new Date(Date.now() + TTL_MS), ip },
      select: { id: true },
    });
    const { subject, intro } = tpl(this.env.PLATFORM_NAME);
    try {
      await this.mailer.send({
        to: target,
        subject,
        text: `${intro}\n\n${code}\n\nالكود صالح لمدة 10 دقايق ولمرة واحدة. لو انت مطلبتش الكود ده، تجاهل الرسالة.\n\n${this.env.PLATFORM_NAME}`,
      });
    } catch (e) {
      this.logger.error(`email to ${target} failed: ${e instanceof Error ? e.message : String(e)}`);
      await this.db.otpChallenge.update({ where: { id: challenge.id }, data: { consumedAt: new Date() } });
      throw new AppError(503, 'EMAIL_NOT_SENT', 'مقدرناش نبعت الإيميل دلوقتي. جرب كمان شوية.');
    }
    return { verificationId: challenge.id, expiresInSeconds: TTL_MS / 1000 };
  }

  /** Verifies and consumes the code. Throws OTP_INVALID for every failure a caller should not distinguish. */
  async consume(verificationId: string, purpose: OtpPurpose, email: string, code: string): Promise<void> {
    const invalid = () => AppError.badRequest('OTP_INVALID', 'الكود غلط أو انتهى. اطلب كود جديد.');
    const target = email.trim().toLowerCase();
    const c = await this.db.otpChallenge.findUnique({ where: { id: verificationId } });
    if (!c || c.purpose !== purpose || c.target !== target || c.consumedAt || c.expiresAt <= new Date()) throw invalid();

    // Count the attempt before checking, atomically, so parallel guesses cannot exceed the limit.
    const counted = await this.db.otpChallenge.updateMany({
      where: { id: c.id, consumedAt: null, attempts: { lt: MAX_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count === 0) throw AppError.badRequest('OTP_TOO_MANY_ATTEMPTS', 'محاولات كتير غلط. اطلب كود جديد.');

    const given = Buffer.from(this.hash(code.trim()));
    if (!/^\d{6}$/.test(code.trim()) || !timingSafeEqual(given, Buffer.from(c.codeHash))) throw invalid();
    const used = await this.db.otpChallenge.updateMany({ where: { id: c.id, consumedAt: null }, data: { consumedAt: new Date() } });
    if (used.count === 0) throw invalid();
  }

  private hash(code: string): string {
    return createHmac('sha256', this.key).update(code).digest('base64url');
  }
}
