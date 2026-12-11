import { randomBytes } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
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
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import type { ResultGetPayload } from '../generated/prisma/models/Result.js';
import { TenantRoute } from '../tenancy/surface.js';
import { approvedRanges, AT_LAB, canSeeOrder, patientAt, recomputeCalculated, syncOrder } from './lifecycle.js';
import { isCriticalFlag, numericFlag, pickRange, type RangeRow, rangeText } from './reference.js';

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
const AmendBody = z.object({ ...ValueFields, version: z.number().int().min(0), reason: z.string().trim().min(5, 'اكتب سبب التعديل').max(300) }).strict();
const DecisionBody = z
  .object({ decision: z.enum(['APPROVED', 'RETURNED']), comment: text(300) })
  .strict()
  .refine((b) => b.decision === 'APPROVED' || b.comment, { path: ['comment'], message: 'اكتب سبب الرجوع عشان اللي هيعدّل يعرف' });
const CriticalBody = z.object({ notifiedTo: z.string().trim().min(3, 'اكتب اسم اللي اتبلّغ وصفته').max(120), note: text(300) }).strict();
const ReleaseBody = z.object({ allowUnpaid: z.boolean().default(false) }).strict();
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

const person = { select: { id: true, fullNameAr: true } } as const;
const resultSelect = {
  id: true, orderId: true, status: true, valueNumeric: true, valueText: true, optionId: true, unit: true, refLow: true, refHigh: true, refText: true, flag: true,
  isCritical: true, criticalNotifiedAt: true, criticalNotifiedTo: true, comment: true, currentVersion: true, enteredAt: true, releasedAt: true, source: true,
  enteredBy: person, criticalNotifiedBy: person,
  option: { select: { id: true, valueAr: true, valueEn: true } },
  specimen: { select: { id: true, barcode: true, status: true, receivedAtBranchId: true, collectedAt: true } },
  test: {
    select: {
      id: true, code: true, nameAr: true, nameEn: true, resultType: true, decimals: true, defaultUnit: true, calculationFormula: true,
      category: { select: { id: true, nameAr: true, nameEn: true, sortOrder: true } },
      testOptions: { orderBy: { sortOrder: 'asc' as const }, select: { id: true, valueAr: true, valueEn: true, isAbnormal: true } },
    },
  },
  resultApprovals: { orderBy: { at: 'desc' as const }, take: 1, select: { stage: true, decision: true, comment: true, version: true, at: true, actor: person } },
} as const;

const dec = (v: { toString(): string } | null, places?: number) => (v == null ? null : places === undefined ? new Decimal(v.toString()).toString() : new Decimal(v.toString()).toFixed(places));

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
  async release(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReleaseBody)) b: z.output<typeof ReleaseBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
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
      return this.orderSheet(db, id, a);
    });
  }

  /** Corrects a released result: a new version with a reason, and a new report version that replaces the old. */
  @Post('results/:id/amend')
  @HttpCode(200)
  @RequirePermission('results.amend')
  async amend(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(AmendBody)) b: z.output<typeof AmendBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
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
      return this.orderSheet(db, r.orderId, a);
    });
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
      const o = await db.order.findUnique({
        where: { id },
        select: {
          id: true, orderNo: true, createdAt: true, branchId: true, status: true,
          branch: { select: { nameAr: true, nameEn: true, addressAr: true, phone: true } },
          patient: { select: { patientNo: true, fullNameAr: true, fullNameEn: true, sex: true, birthDate: true } },
        },
      });
      if (!o || !can(a, 'orders.read', o.branchId) || !(can(a, 'reports.read', o.branchId) || can(a, 'reports.manage', o.branchId))) throw AppError.notFound();
      const report = await db.report.findFirst({
        where: { orderId: id, status: { not: 'REVOKED' } },
        orderBy: { version: 'desc' },
        select: { id: true, version: true, status: true, verificationCode: true, releasedAt: true, amendmentReason: true, releasedBy: person },
      });
      if (!report) throw AppError.notFound('REPORT_NONE', 'لسه مفيش نتايج اتصدرت للطلب ده.');
      const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true, nameEn: true } });
      const results = await db.result.findMany({ where: { orderId: id, status: { in: ['RELEASED', 'AMENDED'] } }, select: resultSelect });
      const collected = results.map((r) => r.specimen?.collectedAt).filter((d): d is Date => !!d).sort((x, y) => x.getTime() - y.getTime())[0] ?? null;
      const approvers = await db.resultApproval.findMany({
        where: { resultId: { in: results.map((r) => r.id) }, stage: 'AUTHORIZED_APPROVAL', decision: 'APPROVED' },
        distinct: ['actorId'],
        select: { actor: person },
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'report.view', entityType: 'Report', entityId: report.id });
      return {
        lab, branch: o.branch,
        order: { id: o.id, orderNo: o.orderNo, createdAt: o.createdAt, collectedAt: collected, complete: o.status === 'RELEASED' },
        patient: { ...o.patient, birthDate: o.patient.birthDate?.toISOString().slice(0, 10) ?? null },
        report,
        approvedBy: approvers.map((x) => x.actor.fullNameAr),
        results: sortResults(results).map((r) => this.out(r)),
      };
    });
  }

  // --- helpers ---

  private async issueReport(db: TenantClient, p: StaffPrincipal, orderId: string, amendmentReason: string | null) {
    const last = await db.report.findFirst({ where: { orderId }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
    return db.report.create({
      data: {
        tenantId: p.tenantId, orderId, version: (last?.version ?? 0) + 1, status: amendmentReason ? 'AMENDED' : 'FINAL',
        verificationCode: randomBytes(8).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(0, 10),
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

  private out(r: ResultRow) {
    const { test, resultApprovals, valueNumeric, refLow, refHigh, option, ...rest } = r;
    const last = resultApprovals[0];
    return {
      ...rest,
      value: valueNumeric !== null ? dec(valueNumeric, test.decimals) : (option?.valueAr ?? r.valueText),
      valueNumeric: dec(valueNumeric, test.decimals),
      option,
      refLow: dec(refLow),
      refHigh: dec(refHigh),
      test: { ...test, category: test.category ? { id: test.category.id, nameAr: test.category.nameAr, nameEn: test.category.nameEn } : null },
      /** sent back at review or approval for this very version: the technician should look again */
      returned: last && last.decision === 'RETURNED' && last.version === r.currentVersion && r.status === 'ENTERED' ? { by: last.actor.fullNameAr, comment: last.comment, at: last.at, stage: last.stage } : null,
      lastDecision: last ?? null,
    };
  }

  private async orderSheet(db: TenantClient, id: string, a: Access) {
    const o = await db.order.findUnique({
      where: { id },
      select: {
        id: true, orderNo: true, status: true, priority: true, createdAt: true, clinicalNotes: true, branchId: true,
        branch: { select: { id: true, nameAr: true } },
        patient: { select: { id: true, patientNo: true, fullNameAr: true, fullNameEn: true, sex: true, birthDate: true } },
      },
    });
    if (!o || !(await canSeeOrder(db, a, 'results.read', o))) throw AppError.notFound();
    const rows = await db.result.findMany({ where: { orderId: id, status: { not: 'CANCELLED' } }, select: resultSelect });
    const reports = await db.report.findMany({ where: { orderId: id }, orderBy: { version: 'desc' }, select: { id: true, version: true, status: true, releasedAt: true, amendmentReason: true } });
    const inv = await db.invoice.findFirst({ where: { orderId: id, voidedAt: null }, select: { balanceDue: true } });
    // the range that would apply, for results not entered yet (so the screen can show it beside the box)
    const preview = new Map<string, string | null>();
    for (const r of rows.filter((x) => x.status === 'PENDING')) {
      const who = await patientAt(db, id, r.specimen?.id ?? null);
      preview.set(r.id, rangeText(pickRange(await approvedRanges(db, r.test.id), who.sex, who.ageDays)));
    }
    const { patient, ...order } = o;
    return {
      order: { ...order, patient: { ...patient, birthDate: patient.birthDate?.toISOString().slice(0, 10) ?? null }, balanceDue: inv ? money(inv.balanceDue.toString()) : '0.00' },
      reports,
      results: sortResults(rows).map((r) => ({ ...this.out(r), refText: r.refText ?? preview.get(r.id) ?? null })),
    };
  }
}

type ResultRow = ResultGetPayload<{ select: typeof resultSelect }>;
type Locked = { id: string; orderId: string; specimen: { id: string } | null; test: { id: string; resultType: string; decimals: number; defaultUnit: string | null; testOptions: { id: string; isAbnormal: boolean }[] } };

/** Report order: by category (the lab's sort order), then test name. */
function sortResults<T extends { test: { nameEn: string; category: { sortOrder: number; nameEn: string } | null } }>(rows: T[]): T[] {
  return [...rows].sort(
    (x, y) =>
      (x.test.category?.sortOrder ?? 1e9) - (y.test.category?.sortOrder ?? 1e9) ||
      (x.test.category?.nameEn ?? '').localeCompare(y.test.category?.nameEn ?? '') ||
      x.test.nameEn.localeCompare(y.test.nameEn),
  );
}
