import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { money } from '../common/money.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { messagesAllowed } from '../consents/consents.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { approvedRanges, AT_LAB, canSeeOrder, patientAt, recomputeCalculated, syncOrder } from './lifecycle.js';
import { loadReport } from './report-data.js';
import { newVerificationCode } from './report-verify.controller.js';
import { maskEmail, noConsent, type NoticeOutcome, type PreparedNotice, ResultNotifyService } from './result-notify.service.js';
import { publicHost } from '../common/public-host.js';
import { dec, person, resultOut, resultSelect, sortResults } from './result-shape.js';
import { isCriticalFlag, numericFlag, pickRange, type RangeRow, rangeText } from './reference.js';
import { previousValues, readableResults } from './trends.js';

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);
const ValueFields = {
  value: z
    .string()
    .trim()
    .regex(/^-?\d{1,12}(\.\d{1,6})?$/, 'اكتب رقم')
    .nullable()
    .optional(),
  optionId: z.uuid().nullable().optional(),
  text: text(2000),
  comment: text(500),
};
const EntryBody = z.object({ ...ValueFields, version: z.number().int().min(0) }).strict();
const AmendBody = z.object({ ...ValueFields, version: z.number().int().min(0), reason: z.string().trim().min(5, 'اكتب سبب التعديل').max(300), notifyPatient: z.boolean().default(true) }).strict();
const DecisionBody = z
  .object({ decision: z.enum(['APPROVED', 'RETURNED']), comment: text(300) })
  .strict()
  .refine((b) => b.decision === 'APPROVED' || b.comment, { path: ['comment'], message: 'اكتب سبب الرجوع عشان اللي هيعدّل يعرف' });
const CriticalBody = z.object({ notifiedTo: z.string().trim().min(3, 'اكتب اسم اللي اتبلّغ وصفته').max(120), note: text(300) }).strict();
const ReleaseBody = z.object({ allowUnpaid: z.boolean().default(false), notifyPatient: z.boolean().default(true) }).strict();
const WorklistQuery = z.object({
  branchId: z.uuid().optional(),
  stage: z.enum(['entry', 'review', 'approve', 'release']).default('entry'),
  q: z.string().trim().max(60).default(''),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

type Status = 'PENDING' | 'ENTERED' | 'TECHNICALLY_REVIEWED' | 'APPROVED' | 'RELEASED' | 'AMENDED' | 'CANCELLED';
const STAGE: Record<z.output<typeof WorklistQuery>['stage'], Status[]> = {
  entry: ['PENDING', 'ENTERED'],
  review: ['ENTERED'],
  approve: ['ENTERED', 'TECHNICALLY_REVIEWED'],
  release: ['APPROVED'],
};
const LOCKED: Status[] = ['APPROVED', 'RELEASED', 'AMENDED', 'CANCELLED'];

/**
 * Results from entry to release. Flags come only from the lab's approved reference ranges, matched to the
 * patient's sex and age when the specimen was taken, and the range used is copied onto the result. Every
 * value change is a new version; released results change only by an amendment with a reason.
 */
@ApiTags('results')
@TenantRoute()
@Controller('v1')
export class ResultsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly notices: ResultNotifyService,
  ) {}

  /** Orders with work at this stage, among specimens the reader's branches received. */
  @Get('lab/worklist')
  @RequirePermission('results.read')
  async worklist(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(WorklistQuery)) q: z.output<typeof WorklistQuery>) {
    if (q.branchId && !can(a, 'results.read', q.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشوف شغل الفرع ده.');
    const scope = q.branchId ? [q.branchId] : branchesWith(a, 'results.read');
    const statuses = STAGE[q.stage];
    const where = {
      status: { not: 'CANCELLED' as const },
      specimens: { some: { status: { in: AT_LAB }, ...(scope === 'all' ? {} : { receivedAtBranchId: { in: scope } }) } },
      results: { some: { status: { in: statuses } } },
      ...(q.q ? { OR: [{ orderNo: { contains: q.q, mode: 'insensitive' as const } }, { patient: { fullNameAr: { contains: q.q, mode: 'insensitive' as const } } }, { specimens: { some: { barcode: q.q } } }] } : {}),
    };
    return this.db.read(p.tenantId, async (db) => {
      const [total, rows] = await Promise.all([
        db.order.count({ where }),
        db.order.findMany({
          where,
          // urgent work first, then oldest first
          orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
          select: {
            id: true, orderNo: true, priority: true, createdAt: true, status: true,
            branch: { select: { id: true, nameAr: true } },
            patient: { select: { id: true, patientNo: true, fullNameAr: true } },
            results: { where: { status: { not: 'CANCELLED' } }, select: { status: true, isCritical: true } },
          },
        }),
      ]);
      return {
        total, page: q.page, pageSize: q.pageSize,
        items: rows.map(({ results, ...o }) => ({
          ...o,
          counts: Object.fromEntries((['PENDING', 'ENTERED', 'TECHNICALLY_REVIEWED', 'APPROVED', 'RELEASED'] as const).map((s) => [s, results.filter((r) => r.status === s || (s === 'RELEASED' && r.status === 'AMENDED')).length])),
          atStage: results.filter((r) => statuses.includes(r.status)).length,
          critical: results.filter((r) => r.isCritical).length,
        })),
      };
    });
  }

  /** The order's result sheet: every test with its value, flag, range and where it stands. */
  @Get('orders/:id/results')
  @RequirePermission('results.read')
  async sheet(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, (db) => this.orderSheet(db, id, a));
  }

  @Put('results/:id')
  @RequirePermission('results.enter')
  async enter(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(EntryBody)) b: z.output<typeof EntryBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const r = await this.lock(db, id, a, 'results.enter');
      if (LOCKED.includes(r.status)) throw AppError.conflict('RESULT_LOCKED', r.status === 'APPROVED' ? 'النتيجة اتعتمدت. لو فيها غلط، المعتمد يرجّعها الأول.' : 'النتيجة اتصدرت. التعديل بيكون بتعديل رسمي بسبب.');
      if (r.test.resultType === 'CALCULATED') throw AppError.conflict('RESULT_CALCULATED', 'النتيجة دي بتتحسب لوحدها من التحاليل التانية.');
      if (r.specimen && !AT_LAB.includes(r.specimen.status)) throw AppError.conflict('SPECIMEN_NOT_RECEIVED', 'العينة لسه متسلمتش في المعمل.');
      if (b.version !== r.currentVersion) throw AppError.conflict('VERSION_CONFLICT', 'حد تاني عدّل النتيجة دي دلوقتي. حدّث الصفحة وراجعها.');
      const v = await this.typedValue(db, r, b);
      const version = r.currentVersion + 1;
      await db.result.update({ where: { id }, data: { ...v, comment: b.comment ?? null, status: 'ENTERED', source: 'MANUAL', currentVersion: version, enteredById: p.userId, enteredAt: new Date(), measuredAt: new Date() } });
      await db.resultVersion.create({ data: { tenantId: p.tenantId, resultId: id, version, valueNumeric: v.valueNumeric, valueText: v.valueText, optionId: v.optionId, unit: v.unit, flag: v.flag, statusAtChange: 'ENTERED', changedById: p.userId } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'result.enter', entityType: 'Result', entityId: id, metadata: { version }, meta }, db);
      await recomputeCalculated(db, p.tenantId, r.orderId, p.userId, null);
      await syncOrder(db, r.orderId);
      return this.orderSheet(db, r.orderId, a);
    });
  }

  /** Sends the result link again (a new link; the old one stops working), e.g. after the patient's email was added. */
  @Post('orders/:id/notify-patient')
  @HttpCode(200)
  @RequirePermission('reports.manage')
  async notifyPatient(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Meta() meta: RequestMeta) {
    const notice = await this.db.tx(p.tenantId, async (db) => {
      const o = await db.order.findUnique({ where: { id }, select: { branchId: true, status: true } });
      if (!o || !can(a, 'reports.manage', o.branchId)) throw AppError.notFound();
      if (o.status === 'CANCELLED') throw AppError.conflict('ORDER_CANCELLED', 'الطلب ملغي.');
      const n = await this.notices.prepare(db, p.tenantId, id, publicHost(req), 'result_ready');
      if (n === 'NO_CONSENT') throw noConsent();
      if (n === 'NO_EMAIL') throw AppError.conflict('NO_EMAIL', 'المريض ملوش إيميل متسجل. ضيفه من صفحة المريض وابعت تاني.');
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'report.notify', entityType: 'Order', entityId: id, metadata: { notificationId: n.notificationId }, meta }, db);
      return n;
    });
    const outcome = await this.notices.deliver(p.tenantId, notice);
    if (outcome === 'FAILED') throw new AppError(503, 'EMAIL_NOT_SENT', 'مقدرناش نبعت الإيميل دلوقتي. جرب كمان شوية.');
    return { notice: outcome, notifications: await this.db.read(p.tenantId, (db) => this.patientNotices(db, id)) };
  }

  /** The code printed on the receipt that opens the online results (created on first print). */
  @Get('orders/:id/access-code')
  @RequirePermission('orders.read')
  async accessCode(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const o = await db.order.findUnique({ where: { id }, select: { branchId: true } });
      if (!o || !can(a, 'orders.read', o.branchId)) throw AppError.notFound();
      const code = await this.notices.accessCode(db, p.tenantId, id);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'order.access_code.view', entityType: 'Order', entityId: id, meta }, db);
      return { code };
    });
  }

  /** A new receipt code, e.g. when the patient lost the receipt; the old one stops working. */
  @Post('orders/:id/access-code/rotate')
  @HttpCode(200)
  @RequirePermission('reports.manage')
  async rotateAccessCode(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const o = await db.order.findUnique({ where: { id }, select: { branchId: true } });
      if (!o || !can(a, 'reports.manage', o.branchId)) throw AppError.notFound();
      const code = await this.notices.rotateAccessCode(db, p.tenantId, id);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'order.access_code.rotate', entityType: 'Order', entityId: id, meta }, db);
      return { code };
    });
  }

  /** A result link the lab hands over itself (copy, or the lab's own WhatsApp); it opens with the receipt code. */
  @Post('orders/:id/result-link')
  @HttpCode(200)
  @RequirePermission('reports.manage')
  async resultLink(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const o = await db.order.findUnique({ where: { id }, select: { branchId: true, status: true } });
      if (!o || !can(a, 'reports.manage', o.branchId)) throw AppError.notFound();
      if (o.status === 'CANCELLED') throw AppError.conflict('ORDER_CANCELLED', 'الطلب ملغي.');
      const link = await this.notices.manualLink(db, p.tenantId, id, publicHost(req));
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'report.link_issued', entityType: 'Order', entityId: id, meta }, db);
      return { ...link, notifications: await this.patientNotices(db, id) };
    });
  }

  /** Messages sent to the patient about an order's results, newest first, addresses masked. */
  @Get('orders/:id/patient-notices')
  @RequirePermission('reports.manage')
  async patientNoticeList(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      const o = await db.order.findUnique({ where: { id }, select: { branchId: true, patient: { select: { id: true, email: true, phone: true } } } });
      if (!o || !can(a, 'reports.manage', o.branchId)) throw AppError.notFound();
      const released = await db.report.count({ where: { orderId: id, status: { not: 'REVOKED' } } });
      return {
        released: released > 0, patientId: o.patient.id, messagesAllowed: await messagesAllowed(db, o.patient.id),
        email: o.patient.email ? maskEmail(o.patient.email) : null, hasPhone: !!o.patient.phone, notifications: await this.patientNotices(db, id),
      };
    });
  }

  /** Records who was told about a critical value and when; required before a critical result is approved. */
  @Post('results/:id/critical-notification')
  @HttpCode(200)
  @RequirePermission('results.enter')
  async critical(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CriticalBody)) b: z.output<typeof CriticalBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const r = await this.lock(db, id, a, 'results.enter');
      if (!r.isCritical) throw AppError.conflict('NOT_CRITICAL', 'النتيجة دي مش حرجة.');
      await db.result.update({ where: { id }, data: { criticalNotifiedAt: new Date(), criticalNotifiedById: p.userId, criticalNotifiedTo: b.note ? `${b.notifiedTo} — ${b.note}` : b.notifiedTo } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'result.critical_notified', entityType: 'Result', entityId: id, metadata: { notifiedTo: b.notifiedTo }, meta }, db);
      return this.orderSheet(db, r.orderId, a);
    });
  }

  /** Technical review by a second person. Returning keeps the value and asks the technician to check it. */
  @Post('results/:id/review')
  @HttpCode(200)
  @RequirePermission('results.review')
  async review(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DecisionBody)) b: z.output<typeof DecisionBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const r = await this.lock(db, id, a, 'results.review');
      if (r.status !== 'ENTERED') throw AppError.conflict('RESULT_STATE', 'المراجعة الفنية للنتايج اللي اتدخلت بس.');
      if (r.enteredById === p.userId) throw AppError.forbidden('SAME_PERSON', 'المراجعة لازم تكون من شخص غير اللي دخّل النتيجة.');
      await db.resultApproval.create({ data: { tenantId: p.tenantId, resultId: id, version: r.currentVersion, stage: 'TECHNICAL_REVIEW', decision: b.decision, actorId: p.userId, comment: b.comment } });
      if (b.decision === 'APPROVED') await db.result.update({ where: { id }, data: { status: 'TECHNICALLY_REVIEWED' } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: `result.review_${b.decision.toLowerCase()}`, entityType: 'Result', entityId: id, meta }, db);
      return this.orderSheet(db, r.orderId, a);
    });
  }

  /**
   * Authorized approval (two-step verification, enforced by the guard). Someone other than whoever entered
   * it; a critical value must have its notification recorded. Returning sends it back for entry.
   */
  @Post('results/:id/approve')
  @HttpCode(200)
  @RequirePermission('results.approve')
  async approve(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DecisionBody)) b: z.output<typeof DecisionBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const r = await this.lock(db, id, a, 'results.approve');
      if (r.status !== 'ENTERED' && r.status !== 'TECHNICALLY_REVIEWED') throw AppError.conflict('RESULT_STATE', r.status === 'PENDING' ? 'النتيجة لسه متدخلتش.' : 'النتيجة دي اتعتمدت قبل كده.');
      if (b.decision === 'APPROVED') {
        if (r.enteredById === p.userId) throw AppError.forbidden('SAME_PERSON', 'الاعتماد لازم يكون من شخص غير اللي دخّل النتيجة.');
        if (r.isCritical && !r.criticalNotifiedAt) throw AppError.conflict('CRITICAL_NOT_NOTIFIED', 'النتيجة حرجة. سجّل مين اتبلّغ بيها الأول.');
      }
      await db.resultApproval.create({ data: { tenantId: p.tenantId, resultId: id, version: r.currentVersion, stage: 'AUTHORIZED_APPROVAL', decision: b.decision, actorId: p.userId, comment: b.comment } });
      await db.result.update({ where: { id }, data: { status: b.decision === 'APPROVED' ? 'APPROVED' : 'ENTERED' } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: `result.approve_${b.decision.toLowerCase()}`, entityType: 'Result', entityId: id, meta }, db);
      await syncOrder(db, r.orderId);
      return this.orderSheet(db, r.orderId, a);
    });
  }

  /**
   * Releases the order's approved results and issues a new report version (the latest one is the valid one).
   * An unpaid balance is not a medical reason to hold results, but it is the lab's call: asked once.
   */
  @Post('orders/:id/release')
  @HttpCode(200)
  @RequirePermission('results.approve')
  async release(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReleaseBody)) b: z.output<typeof ReleaseBody>, @Req() req: Request, @Meta() meta: RequestMeta) {
    const { notice } = await this.db.tx(p.tenantId, async (db) => {
      const o = await db.order.findUnique({ where: { id }, select: { id: true, status: true, branchId: true } });
      if (!o || !(await canSeeOrder(db, a, 'results.read', o))) throw AppError.notFound();
      if (o.status === 'CANCELLED') throw AppError.conflict('ORDER_CANCELLED', 'الطلب ملغي.');
      await db.$queryRaw`SELECT 1 FROM "Order" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const approved = (await db.result.findMany({ where: { orderId: id, status: 'APPROVED' }, select: { id: true, specimen: { select: { receivedAtBranchId: true } } } })).filter((r) =>
        can(a, 'results.approve', r.specimen?.receivedAtBranchId ?? o.branchId),
      );
      if (!approved.length) throw AppError.conflict('NOTHING_TO_RELEASE', 'مفيش نتايج معتمدة مستنية الإصدار.');
      const inv = await db.invoice.findFirst({ where: { orderId: id, voidedAt: null }, select: { balanceDue: true } });
      if (inv && new Decimal(inv.balanceDue.toString()).gt(0) && !b.allowUnpaid) {
        throw AppError.conflict('BALANCE_DUE', 'لسه فيه فلوس على الطلب ده.', { balanceDue: money(inv.balanceDue.toString()) });
      }
      const now = new Date();
      await db.result.updateMany({ where: { id: { in: approved.map((r) => r.id) } }, data: { status: 'RELEASED', releasedAt: now } });
      const report = await this.issueReport(db, p, id, null);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'results.release', entityType: 'Order', entityId: id, metadata: { results: approved.length, report: report.version, unpaid: !!b.allowUnpaid && !!inv }, meta }, db);
      await syncOrder(db, id);
      return { notice: b.notifyPatient ? await this.notices.prepare(db, p.tenantId, id, publicHost(req), 'result_ready') : undefined };
    });
    return this.afterRelease(p, a, id, notice);
  }

  /** Corrects a released result: a new version with a reason, and a new report version that replaces the old. */
  @Post('results/:id/amend')
  @HttpCode(200)
  @RequirePermission('results.amend')
  async amend(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(AmendBody)) b: z.output<typeof AmendBody>, @Req() req: Request, @Meta() meta: RequestMeta) {
    const { orderId, notice } = await this.db.tx(p.tenantId, async (db) => {
      const r = await this.lock(db, id, a, 'results.amend');
      if (r.status !== 'RELEASED' && r.status !== 'AMENDED') throw AppError.conflict('RESULT_STATE', 'التعديل الرسمي للنتايج اللي اتصدرت بس.');
      if (r.test.resultType === 'CALCULATED') throw AppError.conflict('RESULT_CALCULATED', 'عدّل التحاليل اللي النتيجة دي محسوبة منها.');
      if (b.version !== r.currentVersion) throw AppError.conflict('VERSION_CONFLICT', 'حد تاني عدّل النتيجة دي دلوقتي. حدّث الصفحة وراجعها.');
      const v = await this.typedValue(db, r, b);
      const version = r.currentVersion + 1;
      await db.result.update({ where: { id }, data: { ...v, comment: b.comment ?? r.comment, status: 'AMENDED', currentVersion: version } });
      await db.resultVersion.create({ data: { tenantId: p.tenantId, resultId: id, version, valueNumeric: v.valueNumeric, valueText: v.valueText, optionId: v.optionId, unit: v.unit, flag: v.flag, statusAtChange: 'AMENDED', reason: b.reason, changedById: p.userId } });
      await recomputeCalculated(db, p.tenantId, r.orderId, p.userId, b.reason);
      const report = await this.issueReport(db, p, r.orderId, b.reason);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'result.amend', entityType: 'Result', entityId: id, metadata: { version, reason: b.reason, report: report.version }, meta }, db);
      await syncOrder(db, r.orderId);
      return { orderId: r.orderId, notice: b.notifyPatient ? await this.notices.prepare(db, p.tenantId, r.orderId, publicHost(req), 'result_amended') : undefined };
    });
    return this.afterRelease(p, a, orderId, notice);
  }

  @Get('results/:id/history')
  @RequirePermission('results.read')
  async history(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      const r = await db.result.findUnique({ where: { id }, select: { orderId: true, test: { select: { decimals: true } }, order: { select: { branchId: true } } } });
      if (!r || !(await canSeeOrder(db, a, 'results.read', { id: r.orderId, branchId: r.order.branchId }))) throw AppError.notFound();
      const [versions, approvals] = await Promise.all([
        db.resultVersion.findMany({ where: { resultId: id }, orderBy: { version: 'desc' }, select: { version: true, valueNumeric: true, valueText: true, unit: true, flag: true, statusAtChange: true, reason: true, changedAt: true, changedBy: person } }),
        db.resultApproval.findMany({ where: { resultId: id }, orderBy: { at: 'desc' }, select: { version: true, stage: true, decision: true, comment: true, at: true, actor: person } }),
      ]);
      return { versions: versions.map((v) => ({ ...v, valueNumeric: dec(v.valueNumeric, r.test.decimals) })), approvals };
    });
  }

  /** The current report of an order: released results only, as printed. */
  @Get('orders/:id/report')
  @RequirePermission('orders.read')
  async report(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      const o = await db.order.findUnique({ where: { id }, select: { branchId: true } });
      if (!o || !can(a, 'orders.read', o.branchId) || !(can(a, 'reports.read', o.branchId) || can(a, 'reports.manage', o.branchId))) throw AppError.notFound();
      const r = await loadReport(db, id);
      if (!r) throw AppError.notFound('REPORT_NONE', 'لسه مفيش نتايج اتصدرت للطلب ده.');
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'report.view', entityType: 'Report', entityId: r.report.id });
      const { branchId: _, ...out } = r;
      return out;
    });
  }

  // --- helpers ---

  private async patientNotices(db: TenantClient, orderId: string) {
    const rows = await db.notification.findMany({
      where: { recipientType: 'PATIENT', payload: { path: ['orderId'], equals: orderId } },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { id: true, channel: true, templateKey: true, status: true, recipientAddress: true, createdAt: true, sentAt: true, payload: true },
    });
    return rows.map(({ payload, recipientAddress, ...n }) => ({
      ...n,
      to: recipientAddress?.includes('***') ? recipientAddress : recipientAddress ? maskEmail(recipientAddress) : null,
      reportVersion: (payload as { reportVersion?: number } | null)?.reportVersion ?? null,
    }));
  }

  /** After the commit: email the patient (if asked, allowed and possible), then answer with the sheet and what happened. */
  private async afterRelease(p: StaffPrincipal, a: Access, orderId: string, notice: PreparedNotice | 'NO_CONSENT' | 'NO_EMAIL' | undefined) {
    const outcome: NoticeOutcome | null = notice === undefined ? null : typeof notice === 'string' ? notice : await this.notices.deliver(p.tenantId, notice);
    return this.db.read(p.tenantId, (db) => this.orderSheet(db, orderId, a, { notice: outcome }));
  }

  private async issueReport(db: TenantClient, p: StaffPrincipal, orderId: string, amendmentReason: string | null) {
    const last = await db.report.findFirst({ where: { orderId }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
    return db.report.create({
      data: {
        tenantId: p.tenantId, orderId, version: (last?.version ?? 0) + 1, status: amendmentReason ? 'AMENDED' : 'FINAL',
        verificationCode: newVerificationCode(),
        supersedesId: last?.id ?? null, amendmentReason, generatedAt: new Date(), releasedAt: new Date(), releasedById: p.userId,
      },
      select: { id: true, version: true },
    });
  }

  /** Checks and normalises a typed value for the test's result type, with its flag and range snapshot. */
  private async typedValue(db: TenantClient, r: Locked, b: { value?: string | null; optionId?: string | null; text?: string | null }) {
    const who = await patientAt(db, r.orderId, r.specimen?.id ?? null);
    const range = pickRange(await approvedRanges(db, r.test.id), who.sex, who.ageDays);
    const snap = (x: RangeRow | null) => ({ referenceRangeId: x?.id ?? null, refLow: x?.low?.toString() ?? null, refHigh: x?.high?.toString() ?? null, refText: rangeText(x) });
    const unit = range?.unit ?? r.test.defaultUnit;
    if (r.test.resultType === 'NUMERIC') {
      if (!b.value) throw AppError.badRequest('VALUE_REQUIRED', 'اكتب النتيجة.');
      const places = b.value.split('.')[1]?.length ?? 0;
      if (places > r.test.decimals) throw AppError.badRequest('VALUE_INVALID', r.test.decimals ? `التحليل ده بيتكتب بـ ${r.test.decimals} خانات عشرية بالكتير.` : 'التحليل ده بيتكتب رقم صحيح.');
      const flag = numericFlag(new Decimal(b.value), range);
      return { valueNumeric: b.value, valueText: null, optionId: null, unit, flag, isCritical: isCriticalFlag(flag), ...snap(range), criticalNotifiedAt: null, criticalNotifiedById: null, criticalNotifiedTo: null };
    }
    if (r.test.resultType === 'OPTION') {
      const opt = r.test.testOptions.find((o) => o.id === b.optionId);
      if (!opt) throw AppError.badRequest('VALUE_REQUIRED', 'اختار النتيجة من القايمة.');
      return { valueNumeric: null, valueText: null, optionId: opt.id, unit: null, flag: opt.isAbnormal ? ('ABNORMAL' as const) : ('NORMAL' as const), isCritical: false, ...snap(range), criticalNotifiedAt: null, criticalNotifiedById: null, criticalNotifiedTo: null };
    }
    if (!b.text) throw AppError.badRequest('VALUE_REQUIRED', 'اكتب النتيجة.');
    return { valueNumeric: null, valueText: b.text, optionId: null, unit, flag: null, isCritical: false, ...snap(range), criticalNotifiedAt: null, criticalNotifiedById: null, criticalNotifiedTo: null };
  }

  private async lock(db: TenantClient, id: string, a: Access, permission: string) {
    await db.$queryRaw`SELECT 1 FROM "Result" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const r = await db.result.findUnique({
      where: { id },
      select: {
        id: true, orderId: true, status: true, isCritical: true, criticalNotifiedAt: true, enteredById: true, currentVersion: true, comment: true,
        order: { select: { branchId: true, status: true } },
        specimen: { select: { id: true, status: true, receivedAtBranchId: true } },
        test: { select: { id: true, resultType: true, decimals: true, defaultUnit: true, testOptions: { select: { id: true, isAbnormal: true } } } },
      },
    });
    if (!r || !(await canSeeOrder(db, a, 'results.read', { id: r.orderId, branchId: r.order.branchId }))) throw AppError.notFound();
    if (r.order.status === 'CANCELLED') throw AppError.conflict('ORDER_CANCELLED', 'الطلب ده ملغي.');
    // work is done where the specimen was received; a calculated result follows its order
    if (!can(a, permission, r.specimen?.receivedAtBranchId ?? r.order.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تعمل ده على نتايج الفرع ده.');
    return r;
  }

  private async orderSheet(db: TenantClient, id: string, a: Access, extra: { notice?: NoticeOutcome | null } = {}) {
    const o = await db.order.findUnique({
      where: { id },
      select: {
        id: true, orderNo: true, status: true, priority: true, createdAt: true, clinicalNotes: true, branchId: true,
        branch: { select: { id: true, nameAr: true } },
        patient: { select: { id: true, patientNo: true, fullNameAr: true, fullNameEn: true, sex: true, birthDate: true, email: true } },
      },
    });
    if (!o || !(await canSeeOrder(db, a, 'results.read', o))) throw AppError.notFound();
    const notifications = await this.patientNotices(db, id);
    const rows = await db.result.findMany({ where: { orderId: id, status: { not: 'CANCELLED' } }, select: resultSelect });
    const reports = await db.report.findMany({ where: { orderId: id }, orderBy: { version: 'desc' }, select: { id: true, version: true, status: true, releasedAt: true, amendmentReason: true } });
    const inv = await db.invoice.findFirst({ where: { orderId: id, voidedAt: null }, select: { balanceDue: true } });
    // the range that would apply, for results not entered yet (so the screen can show it beside the box)
    const preview = new Map<string, string | null>();
    for (const r of rows.filter((x) => x.status === 'PENDING')) {
      const who = await patientAt(db, id, r.specimen?.id ?? null);
      preview.set(r.id, rangeText(pickRange(await approvedRanges(db, r.test.id), who.sex, who.ageDays)));
    }
    // what the patient was last given for each test, so whoever enters or checks a value can compare
    const before = await previousValues(db, { id, patientId: o.patient.id, createdAt: o.createdAt }, [...new Set(rows.map((r) => r.test.id))], readableResults(a));
    const { patient, ...order } = o;
    const { email, ...who } = patient;
    const allowed = await messagesAllowed(db, patient.id);
    return {
      order: {
        ...order,
        patient: { ...who, birthDate: patient.birthDate?.toISOString().slice(0, 10) ?? null, email: email ? maskEmail(email) : null, messagesAllowed: allowed },
        balanceDue: inv ? money(inv.balanceDue.toString()) : '0.00',
      },
      reports,
      notifications,
      ...extra,
      results: sortResults(rows).map((r) => ({
        ...resultOut(r),
        refText: r.refText ?? preview.get(r.id) ?? null,
        previous: before.found.get(r.test.id) ?? null,
        previousElsewhere: before.elsewhere.has(r.test.id),
      })),
    };
  }
}

type Locked = { id: string; orderId: string; specimen: { id: string } | null; test: { id: string; resultType: string; decimals: number; defaultUnit: string | null; testOptions: { id: string; isAbnormal: boolean }[] } };
