import { createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { AppError } from '../common/app-error.js';
import { messagesAllowed } from '../consents/consents.js';
import { SecretBox, tenantScope } from '../crypto/secret-box.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { Mailer } from '../messaging/mailer.js';

const LINK_TTL_DAYS = 30;
const ID = /^[0-9a-f-]{36}$/;
/** No 0/O, 1/I/L: the receipt code is typed in by hand. 31^8 ≈ 8.5×10^11 codes, and guesses are rate limited. */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const RECEIPT_CODE_LENGTH = 8;
const codeScope = (tenantId: string) => `${tenantScope(tenantId)}:result-access-code`;
/** "ab3d-ef7h" → "AB3DEF7H": dashes, spaces and case do not matter */
export const normalizeReceiptCode = (v: string): string => v.toUpperCase().replace(/[^0-9A-Z]/g, '');

/** A link the lab hands over itself (copied, or sent from the lab's own WhatsApp). */
export interface ManualLink {
  url: string;
  expiresAt: Date;
  /** a ready message without medical data; the patient opens the link with the code on their receipt */
  message: string;
  /** international number without "+", for a wa.me link; null when the patient has no phone */
  whatsappTo: string | null;
}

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

/** NO_CONSENT: the patient has not agreed to result messages, so nothing was written or sent. */
export type NoticeOutcome = 'SENT' | 'FAILED' | 'NO_EMAIL' | 'NO_CONSENT';

export const noConsent = (): AppError =>
  AppError.conflict('NO_CONSENT', 'المريض مش موافق إن المعمل يبعتله رسايل بالنتايج. لو وافق، سجّل موافقته الأول من صفحة المريض.');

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
    private readonly box: SecretBox,
    @InjectEnv() private readonly env: Env,
  ) {
    this.key = Buffer.from(hkdfSync('sha256', Buffer.from(env.MASTER_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'labflow:result-link', 32));
  }

  hash(secret: string): string {
    return createHmac('sha256', this.key).update(secret).digest('base64url');
  }

  /**
   * Writes the link and the outbound message for the order's current report. Writes nothing when the patient has not
   * agreed to result messages (NO_CONSENT, checked first: adding an email would not help) or has no email (NO_EMAIL).
   */
  async prepare(db: TenantClient, tenantId: string, orderId: string, host: string, kind: NoticeKind): Promise<PreparedNotice | 'NO_CONSENT' | 'NO_EMAIL'> {
    const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { orderNo: true, patient: { select: { id: true, email: true, fullNameAr: true } } } });
    if (!(await messagesAllowed(db, o.patient.id))) return 'NO_CONSENT';
    if (!o.patient.email) return 'NO_EMAIL';
    const report = await db.report.findFirst({ where: { orderId, status: { not: 'REVOKED' } }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
    if (!report) throw AppError.notFound('REPORT_NONE', 'لسه مفيش نتايج اتصدرت للطلب ده.');
    const link = await this.newLink(db, tenantId, orderId, report.id, host);
    const n = await db.notification.create({
      data: {
        tenantId, recipientType: 'PATIENT', recipientId: o.patient.id, recipientAddress: o.patient.email, channel: 'EMAIL', templateKey: kind,
        payload: { orderId, reportId: report.id, reportVersion: report.version, linkId: link.id },
      },
      select: { id: true },
    });
    const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true } });
    return { notificationId: n.id, to: o.patient.email, firstName: o.patient.fullNameAr.split(/\s+/)[0] ?? '', labName: lab.nameAr, orderNo: o.orderNo, url: link.url, kind };
  }

  /**
   * A link for the lab to hand over itself, for patients without email: it opens with the code printed on
   * the receipt. Cancels earlier links like any new link, and is recorded among the patient's messages. It is a message
   * from the lab like any other, so it needs the patient's consent to result messages.
   */
  async manualLink(db: TenantClient, tenantId: string, orderId: string, host: string): Promise<ManualLink> {
    const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { orderNo: true, patient: { select: { id: true, fullNameAr: true, phone: true } } } });
    if (!(await messagesAllowed(db, o.patient.id))) throw noConsent();
    const report = await db.report.findFirst({ where: { orderId, status: { not: 'REVOKED' } }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
    if (!report) throw AppError.notFound('REPORT_NONE', 'لسه مفيش نتايج اتصدرت للطلب ده.');
    await this.accessCode(db, tenantId, orderId); // so the receipt the patient holds can open it
    const link = await this.newLink(db, tenantId, orderId, report.id, host);
    await db.notification.create({
      data: {
        tenantId, recipientType: 'PATIENT', recipientId: o.patient.id, channel: 'IN_APP', templateKey: 'result_link_manual', status: 'SENT', sentAt: new Date(),
        payload: { orderId, reportId: report.id, reportVersion: report.version, linkId: link.id },
      },
    });
    const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true } });
    const first = o.patient.fullNameAr.split(/\s+/)[0] ?? '';
    return {
      url: link.url,
      expiresAt: link.expiresAt,
      message: `أهلاً ${first}، نتايج طلبك رقم ${o.orderNo} في ${lab.nameAr} جاهزة. افتح الرابط ده واكتب "كود فتح النتايج" المطبوع على إيصالك:\n${link.url}\nالرابط صالح ${LINK_TTL_DAYS} يوم. متبعتش الكود لحد.`,
      whatsappTo: o.patient.phone ? o.patient.phone.replace(/\D/g, '') : null,
    };
  }

  private async newLink(db: TenantClient, tenantId: string, orderId: string, reportId: string, host: string) {
    await db.reportAccessLink.updateMany({ where: { report: { orderId }, revokedAt: null }, data: { revokedAt: new Date() } });
    const secret = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + LINK_TTL_DAYS * 86_400_000);
    const link = await db.reportAccessLink.create({ data: { tenantId, reportId, tokenHash: this.hash(secret), expiresAt }, select: { id: true } });
    const proto = this.env.COOKIE_SECURE ? 'https' : 'http';
    return { id: link.id, url: `${proto}://${host}/my-results#t=${link.id}.${secret}`, expiresAt };
  }

  /** The order's receipt code, created on first use. Only the sealed form is stored. */
  async accessCode(db: TenantClient, tenantId: string, orderId: string): Promise<string> {
    const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { resultAccessCode: true } });
    if (o.resultAccessCode) return this.box.open(o.resultAccessCode, codeScope(tenantId));
    // two receipts printed at once must not end up with different codes
    await db.order.updateMany({ where: { id: orderId, resultAccessCode: null }, data: { resultAccessCode: this.box.seal(this.newCode(), codeScope(tenantId)) } });
    const sealed = (await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { resultAccessCode: true } })).resultAccessCode!;
    return this.box.open(sealed, codeScope(tenantId));
  }

  /** A new receipt code; the old one stops working (the patient needs a reprinted receipt). */
  async rotateAccessCode(db: TenantClient, tenantId: string, orderId: string): Promise<string> {
    const code = this.newCode();
    await db.order.update({ where: { id: orderId }, data: { resultAccessCode: this.box.seal(code, codeScope(tenantId)) } });
    return code;
  }

  /** Whether `given` is the order's receipt code. An order whose receipt never had a code has none to match. */
  async checkAccessCode(db: TenantClient, tenantId: string, orderId: string, given: string): Promise<boolean> {
    const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { resultAccessCode: true } });
    if (!o.resultAccessCode) return false;
    const a = Buffer.from(this.box.open(o.resultAccessCode, codeScope(tenantId)));
    const b = Buffer.from(normalizeReceiptCode(given));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private newCode(): string {
    let s = '';
    for (let i = 0; i < RECEIPT_CODE_LENGTH; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    return s;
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
      select: { id: true, tokenHash: true, expiresAt: true, revokedAt: true, reportId: true, report: { select: { orderId: true, order: { select: { resultAccessCode: true, patient: { select: { id: true, email: true } } } } } } },
    });
    if (!link || link.revokedAt || link.expiresAt <= new Date()) throw linkInvalid();
    const a = Buffer.from(link.tokenHash);
    const b = Buffer.from(this.hash(secret));
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw linkInvalid();
    return { id: link.id, reportId: link.reportId, orderId: link.report.orderId, patientId: link.report.order.patient.id, email: link.report.order.patient.email, hasReceiptCode: !!link.report.order.resultAccessCode };
  }
}
