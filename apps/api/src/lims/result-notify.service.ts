import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { AppError } from '../common/app-error.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { Mailer } from '../messaging/mailer.js';

const LINK_TTL_DAYS = 30;
const ID = /^[0-9a-f-]{36}$/;

export type NoticeKind = 'result_ready' | 'result_amended';

/** A message written in the caller's transaction, sent with `deliver` after the commit. */
export interface PreparedNotice {
  notificationId: string;
  to: string;
  firstName: string;
  labName: string;
  orderNo: string;
  url: string;
  kind: NoticeKind;
}

export type NoticeOutcome = 'SENT' | 'FAILED' | 'NO_EMAIL';

/** a***@example.com: enough for the patient to recognise the address, not enough to harvest it */
export function maskEmail(email: string): string {
  const [user = '', domain = ''] = email.split('@');
  return `${user.slice(0, 1)}***@${domain}`;
}

export const linkInvalid = (): AppError =>
  AppError.badRequest('RESULT_LINK_INVALID', 'الرابط ده مش صالح أو انتهى أو اتبعت رابط أحدث منه. اطلب من المعمل يبعتلك رابط جديد.');

/**
 * Tells a patient that results are ready, by email, with a personal link and nothing else: no test names,
 * no values. Opening the link still needs a one-time code sent to the same email, so a forwarded or
 * leaked link alone shows nothing. The link carries `{linkId}.{secret}`; only an HMAC of the secret is
 * stored, and a newer link for the same order cancels the older ones.
 */
@Injectable()
export class ResultNotifyService {
  private readonly logger = new Logger(ResultNotifyService.name);
  private readonly key: Buffer;

  constructor(
    private readonly db: TenantDb,
    private readonly mailer: Mailer,
    @InjectEnv() private readonly env: Env,
  ) {
    this.key = Buffer.from(hkdfSync('sha256', Buffer.from(env.MASTER_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'labflow:result-link', 32));
  }

  hash(secret: string): string {
    return createHmac('sha256', this.key).update(secret).digest('base64url');
  }

  /** Writes the link and the outbound message for the order's current report. Null when the patient has no email. */
  async prepare(db: TenantClient, tenantId: string, orderId: string, host: string, kind: NoticeKind): Promise<PreparedNotice | null> {
    const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { orderNo: true, patient: { select: { id: true, email: true, fullNameAr: true } } } });
    if (!o.patient.email) return null;
    const report = await db.report.findFirst({ where: { orderId, status: { not: 'REVOKED' } }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
    if (!report) throw AppError.notFound('REPORT_NONE', 'لسه مفيش نتايج اتصدرت للطلب ده.');
    await db.reportAccessLink.updateMany({ where: { report: { orderId }, revokedAt: null }, data: { revokedAt: new Date() } });
    const secret = randomBytes(32).toString('base64url');
    const link = await db.reportAccessLink.create({
      data: { tenantId, reportId: report.id, tokenHash: this.hash(secret), expiresAt: new Date(Date.now() + LINK_TTL_DAYS * 86_400_000) },
      select: { id: true },
    });
    const n = await db.notification.create({
      data: {
        tenantId, recipientType: 'PATIENT', recipientId: o.patient.id, recipientAddress: o.patient.email, channel: 'EMAIL', templateKey: kind,
        payload: { orderId, reportId: report.id, reportVersion: report.version, linkId: link.id },
      },
      select: { id: true },
    });
    const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true } });
    const proto = this.env.COOKIE_SECURE ? 'https' : 'http';
    return {
      notificationId: n.id, to: o.patient.email, firstName: o.patient.fullNameAr.split(/\s+/)[0] ?? '', labName: lab.nameAr, orderNo: o.orderNo,
      url: `${proto}://${host}/my-results#t=${link.id}.${secret}`, kind,
    };
  }

  /** Sends a prepared message and records the outcome. Never throws: the caller reports the outcome. */
  async deliver(tenantId: string, n: PreparedNotice): Promise<NoticeOutcome> {
    const what = n.kind === 'result_amended'
      ? `فيه نتيجة اتعدّلت في طلبك رقم ${n.orderNo} في ${n.labName}، واتعملت نسخة جديدة من التقرير.`
      : `نتايج طلبك رقم ${n.orderNo} في ${n.labName} جاهزة.`;
    try {
      await this.mailer.send({
        to: n.to,
        subject: n.kind === 'result_amended' ? `نسخة جديدة من تقريرك في ${n.labName}` : `نتايجك جاهزة في ${n.labName}`,
        text:
          `أهلاً ${n.firstName}،\n\n${what}\n\nعشان تشوفها افتح الرابط ده، وهنبعتلك كود تأكيد على الإيميل ده:\n\n${n.url}\n\n` +
          `الرابط صالح ${LINK_TTL_DAYS} يوم وخاص بيك، متبعتوش لحد. لو مكنتش عامل تحاليل في ${n.labName}، تجاهل الرسالة.\n\n${n.labName}`,
      });
      await this.db.tx(tenantId, (db) =>
        db.notification.update({ where: { id: n.notificationId }, data: { status: 'SENT', sentAt: new Date(), attempts: { increment: 1 }, recipientAddress: maskEmail(n.to) } }),
      );
      return 'SENT';
    } catch (e) {
      this.logger.error(`result notice ${n.notificationId} failed: ${e instanceof Error ? e.message : String(e)}`);
      await this.db.tx(tenantId, (db) =>
        db.notification.update({ where: { id: n.notificationId }, data: { status: 'FAILED', attempts: { increment: 1 }, error: 'EMAIL_NOT_SENT', recipientAddress: maskEmail(n.to) } }),
      );
      return 'FAILED';
    }
  }

  /** The link a token names, if it is still usable. Throws RESULT_LINK_INVALID otherwise, without saying why. */
  async findLink(db: TenantClient, token: string) {
    const [id, secret] = token.split('.');
    if (!id || !secret || !ID.test(id)) throw linkInvalid();
    const link = await db.reportAccessLink.findUnique({
      where: { id },
      select: { id: true, tokenHash: true, expiresAt: true, revokedAt: true, reportId: true, report: { select: { orderId: true, order: { select: { patient: { select: { id: true, email: true } } } } } } },
    });
    if (!link || link.revokedAt || link.expiresAt <= new Date()) throw linkInvalid();
    const a = Buffer.from(link.tokenHash);
    const b = Buffer.from(this.hash(secret));
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw linkInvalid();
    return { id: link.id, reportId: link.reportId, orderId: link.report.orderId, patientId: link.report.order.patient.id, email: link.report.order.patient.email };
  }
}
