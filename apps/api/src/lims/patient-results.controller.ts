import { createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { Body, Controller, HttpCode, Logger, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Public } from '../auth/guards.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { AppError } from '../common/app-error.js';
import { publicHost } from '../common/public-host.js';
import { ReportPdfService } from '../documents/report-pdf.service.js';
import { sendDocument } from '../documents/send.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { Mailer } from '../messaging/mailer.js';
import { InjectRedis, RedisService } from '../redis/redis.module.js';
import { TenantRoute } from '../tenancy/surface.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import { loadReport, patientCopy } from './report-data.js';
import { linkInvalid, maskEmail, normalizeReceiptCode, RECEIPT_CODE_LENGTH, ResultNotifyService } from './result-notify.service.js';

const CODE_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;
const ACCESS_TTL_S = 30 * 60;

const token = z.string().trim().min(40).max(200);
const TokenBody = z.object({ token }).strict();
const VerifyBody = z.object({ token, verificationId: z.uuid(), code: z.string().trim().max(10) }).strict();
const ReportBody = z.object({ token, accessToken: z.string().min(20).max(100) }).strict();
const ReceiptBody = z.object({ token, code: z.string().trim().min(1).max(20) }).strict();

const codeInvalid = (): AppError => AppError.badRequest('OTP_INVALID', 'الكود غلط أو انتهى. اطلب كود جديد.');
const accessExpired = (): AppError => new AppError(401, 'RESULT_ACCESS_EXPIRED', 'الجلسة خلصت. اطلب كود جديد عشان تفتح النتايج تاني.');

/**
 * The patient's side of a result link. Three steps: open the link (shows which email the code goes to),
 * ask for a code, enter it. The code buys a 30-minute access token kept only in the page's memory.
 * Every step answers the same "invalid link" for expired, revoked, superseded and wrong tokens.
 */
@Public()
@ApiTags('patient-results')
@TenantRoute()
@Controller('v1/public/results')
export class PatientResultsController {
  private readonly logger = new Logger(PatientResultsController.name);
  private readonly key: Buffer;

  constructor(
    private readonly db: TenantDb,
    private readonly links: ResultNotifyService,
    private readonly mailer: Mailer,
    private readonly rateLimit: RateLimitService,
    private readonly audit: AuditService,
    private readonly pdfs: ReportPdfService,
    @InjectRedis() private readonly redis: RedisService,
    @InjectEnv() env: Env,
  ) {
    this.key = Buffer.from(hkdfSync('sha256', Buffer.from(env.MASTER_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'labflow:result-otp', 32));
  }

  @Post('open')
  @HttpCode(200)
  async open(@Body(new ZodPipe(TokenBody)) b: z.output<typeof TokenBody>, @Meta() meta: RequestMeta) {
    if (meta.ip) await this.rateLimit.consume(`result-open-ip:${meta.ip}`, 60, 3600);
    const tenantId = RequestContextStore.tenant().id;
    return this.db.read(tenantId, async (db) => {
      const link = await this.links.findLink(db, b.token);
      const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true, nameEn: true } });
      return { lab, email: link.email ? maskEmail(link.email) : null, receiptCode: link.hasReceiptCode };
    });
  }

  @Post('code')
  @HttpCode(200)
  async code(@Body(new ZodPipe(TokenBody)) b: z.output<typeof TokenBody>, @Meta() meta: RequestMeta) {
    const tenantId = RequestContextStore.tenant().id;
    const { link, lab, challengeId, code } = await this.db.tx(tenantId, async (db) => {
      const link = await this.links.findLink(db, b.token);
      if (!link.email) throw AppError.conflict('NO_EMAIL', 'مفيش إيميل متسجل ليك في المعمل دلوقتي. كلم المعمل.');
      await this.rateLimit.consume(`result-code:${link.id}`, 3, 600);
      if (meta.ip) await this.rateLimit.consume(`result-code-ip:${meta.ip}`, 10, 3600);
      // a new code cancels the previous one
      await db.otpChallenge.updateMany({ where: { target: link.id, purpose: 'RESULT_ACCESS', consumedAt: null }, data: { consumedAt: new Date() } });
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const c = await db.otpChallenge.create({
        data: { tenantId, target: link.id, purpose: 'RESULT_ACCESS', channel: 'EMAIL', codeHash: this.hash(code), expiresAt: new Date(Date.now() + CODE_TTL_MS), ip: meta.ip },
        select: { id: true },
      });
      const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true } });
      return { link, lab, challengeId: c.id, code };
    });
    try {
      await this.mailer.send({
        to: link.email!,
        subject: `كود فتح نتايجك في ${lab.nameAr}`,
        text: `كود فتح نتايجك في ${lab.nameAr}:\n\n${code}\n\nالكود صالح 10 دقايق ولمرة واحدة. متقولوش لحد، المعمل عمره ما هيطلبه منك.\n\n${lab.nameAr}`,
      });
    } catch (e) {
      this.logger.error(`result code email failed: ${e instanceof Error ? e.message : String(e)}`);
      await this.db.tx(tenantId, (db) => db.otpChallenge.updateMany({ where: { id: challengeId }, data: { consumedAt: new Date() } }));
      throw new AppError(503, 'EMAIL_NOT_SENT', 'مقدرناش نبعت الإيميل دلوقتي. جرب كمان شوية.');
    }
    return { verificationId: challengeId, email: maskEmail(link.email!), expiresInSeconds: CODE_TTL_MS / 1000 };
  }

  @Post('verify')
  @HttpCode(200)
  async verify(@Body(new ZodPipe(VerifyBody)) b: z.output<typeof VerifyBody>, @Meta() meta: RequestMeta) {
    const tenantId = RequestContextStore.tenant().id;
    const { patientId, linkId } = await this.db.tx(tenantId, async (db) => {
      const link = await this.links.findLink(db, b.token);
      const c = await db.otpChallenge.findFirst({ where: { id: b.verificationId, purpose: 'RESULT_ACCESS', target: link.id } });
      if (!c || c.consumedAt || c.expiresAt <= new Date()) throw codeInvalid();
      return { patientId: link.patientId, linkId: link.id, challenge: c };
    });
    // Count the attempt in its own commit before checking, so a wrong code still uses one up.
    const counted = await this.db.tx(tenantId, (db) =>
      db.otpChallenge.updateMany({ where: { id: b.verificationId, consumedAt: null, attempts: { lt: MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } }),
    );
    if (counted.count === 0) throw AppError.badRequest('OTP_TOO_MANY_ATTEMPTS', 'محاولات كتير غلط. اطلب كود جديد.');
    const c = await this.db.read(tenantId, (db) => db.otpChallenge.findFirstOrThrow({ where: { id: b.verificationId }, select: { codeHash: true } }));
    const given = Buffer.from(this.hash(b.code));
    const stored = Buffer.from(c.codeHash);
    if (!/^\d{6}$/.test(b.code) || given.length !== stored.length || !timingSafeEqual(given, stored)) throw codeInvalid();
    const used = await this.db.tx(tenantId, (db) => db.otpChallenge.updateMany({ where: { id: b.verificationId, consumedAt: null }, data: { consumedAt: new Date() } }));
    if (!used.count) throw codeInvalid();

    return this.grant(tenantId, linkId, patientId, 'EMAIL_CODE', meta);
  }

  /**
   * The other way in, for patients without email: the code printed on their receipt. Guesses are limited
   * per link, per order (a new link does not reset it) and per address; the count is spent before checking.
   */
  @Post('verify-receipt')
  @HttpCode(200)
  async verifyReceipt(@Body(new ZodPipe(ReceiptBody)) b: z.output<typeof ReceiptBody>, @Meta() meta: RequestMeta) {
    const tenantId = RequestContextStore.tenant().id;
    const link = await this.db.read(tenantId, (db) => this.links.findLink(db, b.token));
    await this.rateLimit.consume(`result-receipt:${link.id}`, 5, 3600);
    await this.rateLimit.consume(`result-receipt-order:${link.orderId}`, 10, 86_400);
    if (meta.ip) await this.rateLimit.consume(`result-receipt-ip:${meta.ip}`, 20, 3600);
    const code = normalizeReceiptCode(b.code);
    const ok = code.length === RECEIPT_CODE_LENGTH && (await this.db.read(tenantId, (db) => this.links.checkAccessCode(db, tenantId, link.orderId, code)));
    if (!ok) {
      await this.audit.record(tenantId, { actorType: 'ANONYMOUS', action: 'result_link.receipt_code_failed', entityType: 'ReportAccessLink', entityId: link.id, meta });
      throw AppError.badRequest('RECEIPT_CODE_INVALID', 'الكود ده مش مطابق للي على إيصال الطلب ده. راجعه حرف حرف.');
    }
    return this.grant(tenantId, link.id, link.patientId, 'RECEIPT_CODE', meta);
  }

  private async grant(tenantId: string, linkId: string, patientId: string, method: 'EMAIL_CODE' | 'RECEIPT_CODE', meta: RequestMeta) {
    const accessToken = randomBytes(32).toString('base64url');
    await this.redis.set(this.accessKey(accessToken), JSON.stringify({ tenantId, linkId }), 'EX', ACCESS_TTL_S);
    await this.audit.record(tenantId, { actorType: 'PATIENT', actorId: patientId, action: 'result_link.verify', entityType: 'ReportAccessLink', entityId: linkId, metadata: { method }, meta });
    return { accessToken, expiresInSeconds: ACCESS_TTL_S };
  }

  @Post('report')
  @HttpCode(200)
  async report(@Body(new ZodPipe(ReportBody)) b: z.output<typeof ReportBody>, @Meta() meta: RequestMeta) {
    const tenantId = RequestContextStore.tenant().id;
    const grant = await this.grantOf(b.accessToken, tenantId);
    return this.db.tx(tenantId, async (db) => {
      const link = await this.links.findLink(db, b.token);
      if (link.id !== grant.linkId) throw linkInvalid();
      const r = await loadReport(db, link.orderId);
      if (!r) throw linkInvalid();
      const now = new Date();
      await db.reportAccessLink.update({ where: { id: link.id }, data: { lastUsedAt: now } });
      await db.report.updateMany({ where: { id: r.report.id, firstViewedAt: null }, data: { firstViewedAt: now } });
      await this.audit.record(tenantId, { actorType: 'PATIENT', actorId: link.patientId, action: 'report.view', entityType: 'Report', entityId: r.report.id, meta }, db);
      return patientCopy(r);
    });
  }

  /** The same report as PDF, for the same 30-minute access. */
  @Post('report/pdf')
  @HttpCode(200)
  async reportPdf(@Body(new ZodPipe(ReportBody)) b: z.output<typeof ReportBody>, @Req() req: Request, @Res() res: Response, @Meta() meta: RequestMeta) {
    const tenantId = RequestContextStore.tenant().id;
    const grant = await this.grantOf(b.accessToken, tenantId);
    let patientId: string | null = null;
    const pdf = await this.pdfs.download(
      tenantId,
      publicHost(req),
      { type: 'SYSTEM', id: null },
      async (db) => {
        const link = await this.links.findLink(db, b.token);
        if (link.id !== grant.linkId) throw linkInvalid();
        patientId = link.patientId;
        const r = await loadReport(db, link.orderId);
        if (!r) throw linkInvalid();
        await db.reportAccessLink.update({ where: { id: link.id }, data: { lastUsedAt: new Date() } });
        return r;
      },
      (db, r) => this.audit.record(tenantId, { actorType: 'PATIENT', actorId: patientId, action: 'report.download', entityType: 'Report', entityId: r.report.id, metadata: { version: r.report.version, via: 'link' }, meta }, db),
    );
    sendDocument(res, pdf.bytes, 'application/pdf', pdf.fileName);
  }

  private async grantOf(accessToken: string, tenantId: string) {
    const raw = await this.redis.get(this.accessKey(accessToken));
    const grant = raw ? (JSON.parse(raw) as { tenantId: string; linkId: string }) : null;
    if (!grant || grant.tenantId !== tenantId) throw accessExpired();
    return grant;
  }

  private hash(code: string): string {
    return createHmac('sha256', this.key).update(code).digest('base64url');
  }

  /** Only a hash of the access token is stored, so reading Redis does not hand out sessions. */
  private accessKey(t: string): string {
    return `result-access:${createHash('sha256').update(t).digest('base64url')}`;
  }
}
