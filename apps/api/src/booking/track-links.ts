import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppError } from '../common/app-error.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import type { TenantClient } from '../database/tenant-db.service.js';

/** A link stays usable for a day after the visit's window, then shows nothing. */
const AFTER_VISIT_MS = 24 * 3600_000;

export const trackLinkInvalid = () => AppError.notFound('TRACK_LINK_INVALID', 'الرابط ده مش صالح أو انتهى. اسأل المعمل على رابط جديد.');

/**
 * The patient's "follow your visit" link: `{visitId}.{secret}` in the URL fragment, only an HMAC of the
 * secret stored on the visit. Making a new link stops the old one. It shows the visit's progress and nothing
 * medical, no address, no full names.
 */
@Injectable()
export class VisitTrackLinks {
  private readonly key: Buffer;

  constructor(@InjectEnv() private readonly env: Env) {
    this.key = Buffer.from(hkdfSync('sha256', Buffer.from(env.MASTER_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'labflow:visit-track', 32));
  }

  async issue(db: TenantClient, homeVisitId: string, scheduledEnd: Date, host: string) {
    const secret = randomBytes(32).toString('base64url');
    const expiresAt = new Date(scheduledEnd.getTime() + AFTER_VISIT_MS);
    await db.homeVisit.update({ where: { id: homeVisitId }, data: { trackTokenHash: this.hash(secret), trackTokenExpiresAt: expiresAt } });
    const proto = this.env.COOKIE_SECURE ? 'https' : 'http';
    return { url: `${proto}://${host}/track#t=${homeVisitId}.${secret}`, expiresAt };
  }

  /** The visit a link opens; one "invalid" answer for every way a link can be wrong. */
  async find(db: TenantClient, token: string): Promise<string> {
    const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!m) throw trackLinkInvalid();
    const hv = await db.homeVisit.findUnique({ where: { id: m[1] }, select: { id: true, trackTokenHash: true, trackTokenExpiresAt: true } });
    if (!hv?.trackTokenHash || !hv.trackTokenExpiresAt || hv.trackTokenExpiresAt.getTime() < Date.now()) throw trackLinkInvalid();
    const a = Buffer.from(this.hash(m[2]!));
    const b = Buffer.from(hv.trackTokenHash);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw trackLinkInvalid();
    return hv.id;
  }

  private hash(secret: string): string {
    return createHmac('sha256', this.key).update(secret).digest('base64url');
  }
}
