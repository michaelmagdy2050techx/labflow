import { Body, Controller, Delete, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { RequirePermission } from '../rbac/permission.guard.js';
import { TenantRoute } from '../tenancy/surface.js';
import { optText } from './shared.js';

const Value = z
  .string()
  .trim()
  .regex(/^-?\d{1,12}(\.\d{1,6})?$/, 'رقم بحد أقصى 6 خانات عشرية')
  .nullable()
  .default(null);
const Days = z.number().int().min(0).max(54_750).nullable().default(null);

const RangeFields = z
  .object({
    unit: z.string().trim().min(1, 'اكتب الوحدة').max(40),
    sex: z.enum(['MALE', 'FEMALE']).nullable().default(null),
    ageMinDays: Days,
    ageMaxDays: Days,
    low: Value,
    high: Value,
    criticalLow: Value,
    criticalHigh: Value,
    textNormal: optText(200),
    displayText: optText(100),
  })
  .strict();
type RangeInput = z.output<typeof RangeFields>;

export const rangeSelect = {
  id: true, unit: true, sex: true, ageMinDays: true, ageMaxDays: true, low: true, high: true, criticalLow: true, criticalHigh: true,
  textNormal: true, displayText: true, status: true, createdAt: true, reviewedAt: true,
  createdBy: { select: { id: true, fullNameAr: true } },
  reviewedBy: { select: { id: true, fullNameAr: true } },
} as const;
const dec = (v: { toString(): string } | null) => (v == null ? null : new Decimal(v.toString()).toString());
export const rangeOut = <T extends { low: unknown; high: unknown; criticalLow: unknown; criticalHigh: unknown }>(r: T) => ({
  ...r,
  low: dec(r.low as never),
  high: dec(r.high as never),
  criticalLow: dec(r.criticalLow as never),
  criticalHigh: dec(r.criticalHigh as never),
});

const bad = (m: string) => AppError.badRequest('RANGE_INVALID', m);
const lt = (a: string | null, b: string | null) => a !== null && b !== null && new Decimal(a).gt(new Decimal(b));

/** Consistency rules; nothing here knows what a "normal" value is: the lab decides. */
function validate(r: RangeInput, resultType: string): void {
  if (r.ageMinDays !== null && r.ageMaxDays !== null && r.ageMinDays >= r.ageMaxDays) throw bad('بداية الفئة العمرية لازم تكون أقل من نهايتها.');
  if (resultType === 'NUMERIC' || resultType === 'CALCULATED') {
    if (r.low === null && r.high === null) throw bad('اكتب الحد الأدنى أو الأعلى على الأقل.');
    if (lt(r.low, r.high)) throw bad('الحد الأدنى أكبر من الأعلى.');
    if (lt(r.criticalLow, r.low)) throw bad('الحد الحرج الأدنى لازم يكون أقل من الحد الأدنى أو يساويه.');
    if (lt(r.high, r.criticalHigh)) throw bad('الحد الحرج الأعلى لازم يكون أكبر من الحد الأعلى أو يساويه.');
  } else {
    if (r.low !== null || r.high !== null || r.criticalLow !== null || r.criticalHigh !== null) throw bad('التحليل ده نتيجته نص أو اختيار: اكتب القيمة الطبيعية كنص.');
    if (!r.textNormal) throw bad('اكتب النتيجة الطبيعية.');
  }
}

const overlaps = (a: { ageMinDays: number | null; ageMaxDays: number | null }, b: { ageMinDays: number | null; ageMaxDays: number | null }) =>
  (a.ageMinDays ?? 0) < (b.ageMaxDays ?? Infinity) && (b.ageMinDays ?? 0) < (a.ageMaxDays ?? Infinity);

/**
 * Reference ranges (docs/09): written as drafts by `catalog.ranges.edit`, used only after a different person
 * with `catalog.ranges.approve` approves them. Approving retires the approved ranges it replaces (same
 * sex, overlapping ages). Ranges are never deleted once approved, so old results keep their range.
 */
@ApiTags('catalog')
@TenantRoute()
@Controller('v1/catalog')
export class RangesController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Post('tests/:testId/ranges')
  @RequirePermission('catalog.ranges.edit')
  async create(@CurrentStaff() p: StaffPrincipal, @Param('testId', ParseUUIDPipe) testId: string, @Body(new ZodPipe(RangeFields)) b: RangeInput, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const t = await db.test.findUnique({ where: { id: testId }, select: { resultType: true } });
      if (!t) throw AppError.notFound();
      validate(b, t.resultType);
      const r = await db.testReferenceRange.create({ data: { tenantId: p.tenantId, testId, ...b, status: 'DRAFT', createdById: p.userId }, select: rangeSelect });
      await this.log(db, p, meta, 'catalog.range_draft', r.id, { testId });
      return rangeOut(r);
    });
  }

  @Patch('ranges/:id')
  @RequirePermission('catalog.ranges.edit')
  async update(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RangeFields.partial().strict())) b: Partial<RangeInput>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const cur = await this.draft(db, id);
      const { test, id: _id, status: _s, createdById: _c, ...fields } = cur;
      validate({ ...fields, ...b } as RangeInput, test.resultType);
      // whoever edits a draft becomes its author: they cannot then approve it themselves
      const r = await db.testReferenceRange.update({ where: { id }, data: { ...b, createdById: p.userId }, select: rangeSelect });
      await this.log(db, p, meta, 'catalog.range_update', id, { fields: Object.keys(b) });
      return rangeOut(r);
    });
  }

  @Delete('ranges/:id')
  @HttpCode(204)
  @RequirePermission('catalog.ranges.edit')
  async remove(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta): Promise<void> {
    await this.db.tx(p.tenantId, async (db) => {
      await this.draft(db, id);
      await db.testReferenceRange.delete({ where: { id } });
      await this.log(db, p, meta, 'catalog.range_delete', id);
    });
  }

  @Post('ranges/:id/approve')
  @HttpCode(200)
  @RequirePermission('catalog.ranges.approve')
  async approve(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const cur = await this.draft(db, id);
      if (cur.createdById === p.userId) throw AppError.forbidden('SAME_PERSON', 'القيمة المرجعية لازم يعتمدها شخص غير اللي كتبها.');
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`ranges:${cur.testId}`}, 0))`;
      const approved = await db.testReferenceRange.findMany({ where: { testId: cur.testId, status: 'APPROVED', sex: cur.sex }, select: { id: true, ageMinDays: true, ageMaxDays: true } });
      // a range for both sexes (sex null) also replaces sex-specific ones it overlaps, and vice versa
      const other = await db.testReferenceRange.findMany({
        where: { testId: cur.testId, status: 'APPROVED', ...(cur.sex ? { sex: null } : { sex: { not: null } }) },
        select: { id: true, ageMinDays: true, ageMaxDays: true },
      });
      const retire = [...approved, ...other].filter((r) => overlaps(r, cur)).map((r) => r.id);
      if (retire.length) await db.testReferenceRange.updateMany({ where: { id: { in: retire } }, data: { status: 'RETIRED' } });
      const r = await db.testReferenceRange.update({ where: { id }, data: { status: 'APPROVED', reviewedById: p.userId, reviewedAt: new Date() }, select: rangeSelect });
      await this.log(db, p, meta, 'catalog.range_approve', id, { testId: cur.testId, retired: retire });
      return { range: rangeOut(r), retired: retire };
    });
  }

  @Post('ranges/:id/retire')
  @HttpCode(204)
  @RequirePermission('catalog.ranges.approve')
  async retire(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta): Promise<void> {
    await this.db.tx(p.tenantId, async (db) => {
      const res = await db.testReferenceRange.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'RETIRED' } });
      if (!res.count) throw AppError.conflict('RANGE_NOT_APPROVED', 'القيمة دي مش معتمدة.');
      await this.log(db, p, meta, 'catalog.range_retire', id);
    });
  }

  private async draft(db: TenantClient, id: string) {
    const r = await db.testReferenceRange.findUnique({
      where: { id },
      select: {
        id: true, testId: true, status: true, createdById: true, unit: true, sex: true, ageMinDays: true, ageMaxDays: true, textNormal: true, displayText: true,
        low: true, high: true, criticalLow: true, criticalHigh: true, test: { select: { resultType: true } },
      },
    });
    if (!r) throw AppError.notFound();
    if (r.status !== 'DRAFT') throw AppError.conflict('RANGE_NOT_DRAFT', 'القيمة دي اتعتمدت أو اتوقفت ومينفعش تتعدّل. اعمل مسودة جديدة.');
    return { ...r, low: dec(r.low), high: dec(r.high), criticalLow: dec(r.criticalLow), criticalHigh: dec(r.criticalHigh) };
  }

  private log(db: TenantClient, p: StaffPrincipal, meta: RequestMeta, action: string, id: string, metadata?: Record<string, unknown>) {
    return this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action, entityType: 'TestReferenceRange', entityId: id, metadata, meta }, db);
  }
}
