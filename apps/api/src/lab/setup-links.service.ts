import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { AppError } from '../common/app-error.js';
import type { TenantClient } from '../database/tenant-db.service.js';
import { Mailer } from '../messaging/mailer.js';

const TTL_MS = 72 * 3600_000;
const ID = /^[0-9a-f-]{36}$/;

export interface IssuedLink {
  /** Shown to the manager only when the link could not be emailed to the employee. */
  link: string | null;
  emailed: boolean;
  expiresAt: Date;
}

const invalid = (): AppError => AppError.badRequest('SETUP_LINK_INVALID', 'الرابط ده مش صالح أو انتهى. اطلب رابط جديد من مدير المعمل.');

/**
 * One-time links that let a staff member choose their password (first sign-in or reset by a manager).
 * The link carries `{challengeId}.{secret}`; only an HMAC of the secret is stored. A new link cancels the
 * previous one. Links are emailed when the employee has an email; otherwise the manager hands it over.
 */
@Injectable()
export class SetupLinkService {
  private readonly logger = new Logger(SetupLinkService.name);
  private readonly key: Buffer;

  constructor(
    private readonly mailer: Mailer,
    @InjectEnv() private readonly env: Env,
  ) {
    this.key = Buffer.from(hkdfSync('sha256', Buffer.from(env.MASTER_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'labflow:setup-link', 32));
  }

  private hash(secret: string): string {
    return createHmac('sha256', this.key).update(secret).digest('base64url');
  }

  /** Creates the link inside the caller's transaction; send it with `deliver` after the commit. */
  async create(db: TenantClient, tenantId: string, userId: string, host: string): Promise<{ url: string; expiresAt: Date }> {
    await db.otpChallenge.updateMany({ where: { target: userId, purpose: 'PASSWORD_RESET', consumedAt: null }, data: { consumedAt: new Date() } });
    const secret = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + TTL_MS);
    const c = await db.otpChallenge.create({
      data: { tenantId, target: userId, purpose: 'PASSWORD_RESET', channel: 'EMAIL', codeHash: this.hash(secret), expiresAt },
      select: { id: true },
    });
    const proto = this.env.COOKIE_SECURE ? 'https' : 'http';
    return { url: `${proto}://${host}/set-password#t=${c.id}.${secret}`, expiresAt };
  }

  async deliver(to: { email: string | null; name: string }, labName: string, link: { url: string; expiresAt: Date }): Promise<IssuedLink> {
    if (!to.email) return { link: link.url, emailed: false, expiresAt: link.expiresAt };
    try {
      await this.mailer.send({
        to: to.email,
        subject: `حسابك في ${labName}`,
        text:
          `أهلاً ${to.name}،\n\nاتعمل لك حساب في نظام ${labName}. افتح الرابط ده واختار كلمة السر بتاعتك:\n\n${link.url}\n\n` +
          `الرابط صالح 3 أيام ولمرة واحدة. لو مكنتش مستني الرسالة دي، تجاهلها.\n\n${this.env.PLATFORM_NAME}`,
      });
      return { link: null, emailed: true, expiresAt: link.expiresAt };
    } catch (e) {
      this.logger.error(`setup link email failed: ${e instanceof Error ? e.message : String(e)}`);
      throw new AppError(503, 'EMAIL_NOT_SENT', 'مقدرناش نبعت الإيميل دلوقتي. جرب "رابط جديد" كمان شوية.');
    }
  }

  /** The user the token belongs to, without using it. */
  async peek(db: TenantClient, token: string): Promise<string> {
    return (await this.find(db, token)).target;
  }

  /** Uses the token once; returns the user id. */
  async consume(db: TenantClient, token: string): Promise<string> {
    const c = await this.find(db, token);
    const used = await db.otpChallenge.updateMany({ where: { id: c.id, consumedAt: null }, data: { consumedAt: new Date() } });
    if (!used.count) throw invalid();
    return c.target;
  }

  private async find(db: TenantClient, token: string) {
    const [id, secret] = token.split('.');
    if (!id || !secret || !ID.test(id)) throw invalid();
    const c = await db.otpChallenge.findFirst({ where: { id, purpose: 'PASSWORD_RESET' } });
    if (!c || c.consumedAt || c.expiresAt < new Date()) throw invalid();
    const a = Buffer.from(c.codeHash);
    const b = Buffer.from(this.hash(secret));
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw invalid();
    return c;
  }
}
