import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Amount, money, moneyOrNull } from '../common/money.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { rangeOut, rangeSelect } from './ranges.controller.js';
import { Code, codeTaken, optText, slugOf } from './shared.js';

const TestFields = {
  code: Code,
  nameAr: z.string().trim().min(2).max(160),
  nameEn: z.string().trim().min(2).max(160),
  categoryId: z.uuid().nullable().default(null),
  descriptionAr: optText(2000),
  descriptionEn: optText(2000),
  specimenTypeId: z.uuid().nullable().default(null),
  containerTypeId: z.uuid().nullable().default(null),
  preparationAr: optText(1000),
  preparationEn: optText(1000),
  fastingHours: z.number().int().min(0).max(72).default(0),
  turnaroundHours: z.number().int().min(1, 'وقت النتيجة ساعة على الأقل').max(2160),
  methodology: optText(200),
  resultType: z.enum(['NUMERIC', 'TEXT', 'OPTION', 'CALCULATED']).default('NUMERIC'),
  defaultUnit: optText(40),
  decimals: z.number().int().min(0).max(6).default(2),
  isOutsourced: z.boolean().default(false),
  outsourceLabName: optText(160),
  loincCode: optText(20),
  calculationFormula: optText(500),
  isOrderableOnline: z.boolean().default(true),
};
const CreateBody = z
  .object({ ...TestFields, price: Amount, internalCost: Amount.nullable().default(null) })
  .strict()
  .refine((b) => b.resultType !== 'CALCULATED' || b.calculationFormula, { path: ['calculationFormula'], message: 'التحليل المحسوب محتاج معادلة' })
  .refine((b) => !b.isOutsourced || b.outsourceLabName, { path: ['outsourceLabName'], message: 'اكتب اسم المعمل اللي بيتبعتله' });
const PatchBody = z
  .object(Object.fromEntries(Object.entries(TestFields).map(([k, v]) => [k, (v as z.ZodType).optional()])) as { [K in keyof typeof TestFields]: z.ZodOptional<(typeof TestFields)[K]> })
  .extend({ isActive: z.boolean().optional() })
  .strict();
const PriceBody = z.object({ price: Amount, internalCost: Amount.nullable().optional(), reason: z.string().trim().min(3, 'اكتب سبب تغيير السعر').max(300) }).strict();
const BranchesBody = z
  .array(z.object({ branchId: z.uuid(), isAvailable: z.boolean(), priceOverride: Amount.nullable() }).strict())
  .max(500);
const OptionsBody = z
  .array(
    z
      .object({
        id: z.uuid().optional(),
        valueAr: z.string().trim().min(1).max(120),
        valueEn: z.string().trim().min(1).max(120),
        isAbnormal: z.boolean().default(false),
      })
      .strict(),
  )
  .max(50);
const ListQuery = z.object({
  q: z.string().trim().max(100).default(''),
  categoryId: z.uuid().optional(),
  active: z.enum(['all', 'active', 'inactive']).default('all'),
});
const PriceListQuery = z.object({ branchId: z.uuid() });

const listSelect = {
  id: true, code: true, nameAr: true, nameEn: true, categoryId: true, specimenTypeId: true, containerTypeId: true, resultType: true, defaultUnit: true,
  turnaroundHours: true, fastingHours: true, price: true, isActive: true, isOrderableOnline: true, isOutsourced: true,
  _count: { select: { testReferenceRanges: { where: { status: 'APPROVED' as const } } } },
} as const;
type ListRow = { price: { toString(): string }; _count: { testReferenceRanges: number } } & Record<string, unknown>;
const listOut = ({ price, _count, ...t }: ListRow) => ({ ...t, price: money(price.toString()), approvedRanges: _count.testReferenceRanges });

const TOKEN = /\{([A-Z0-9_-]+)\}/g;

/**
 * Tests the lab offers. Prices are kept as exact decimals, every change is written to the price history
 * with a reason, and changing a price needs `catalog.pricing` in addition to `catalog.update`.
 * Reference ranges are never preloaded: each lab enters and approves its own (ranges.controller).
 */
@ApiTags('catalog')
@TenantRoute()
@Controller('v1/catalog')
export class TestsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get('tests')
  @RequirePermission('catalog.read')
  async list(@CurrentStaff() p: StaffPrincipal, @Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>) {
    const rows = await this.db.read(p.tenantId, (db) =>
      db.test.findMany({
        where: {
          ...(q.categoryId ? { categoryId: q.categoryId } : {}),
          ...(q.active === 'all' ? {} : { isActive: q.active === 'active' }),
          ...(q.q
            ? { OR: [{ code: { contains: q.q, mode: 'insensitive' } }, { nameAr: { contains: q.q, mode: 'insensitive' } }, { nameEn: { contains: q.q, mode: 'insensitive' } }] }
            : {}),
        },
        orderBy: [{ isActive: 'desc' }, { nameEn: 'asc' }],
        take: 1000,
        select: listSelect,
      }),
    );
    return rows.map(listOut);
  }

  @Get('tests/:id')
  @RequirePermission('catalog.read')
  async get(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    const t = await this.db.read(p.tenantId, (db) =>
      db.test.findUnique({
        where: { id },
        include: {
          testOptions: { orderBy: { sortOrder: 'asc' }, select: { id: true, valueAr: true, valueEn: true, isAbnormal: true } },
          testBranchAvailabilities: { select: { branchId: true, isAvailable: true, priceOverride: true } },
          testReferenceRanges: { where: { status: { not: 'RETIRED' } }, orderBy: [{ sex: 'asc' }, { ageMinDays: 'asc' }], select: rangeSelect },
          priceHistories: { orderBy: { changedAt: 'desc' }, take: 50, select: { id: true, branchId: true, oldPrice: true, newPrice: true, reason: true, changedAt: true, changedById: true } },
        },
      }),
    );
    if (!t) throw AppError.notFound();
    const { price, internalCost, testOptions, testBranchAvailabilities, testReferenceRanges, priceHistories, tenantId: _t, ...rest } = t;
    const pricing = can(a, 'catalog.pricing');
    const changers = pricing && priceHistories.length
      ? new Map(
          (await this.db.read(p.tenantId, (db) => db.user.findMany({ where: { id: { in: [...new Set(priceHistories.map((h) => h.changedById))] } }, select: { id: true, fullNameAr: true } }))).map((u) => [u.id, u.fullNameAr]),
        )
      : new Map<string, string>();
    return {
      ...rest,
      price: money(price.toString()),
      // cost is commercial detail: only for people who manage prices
      internalCost: pricing ? moneyOrNull(internalCost) : null,
      options: testOptions,
      branches: testBranchAvailabilities.map((b) => ({ ...b, priceOverride: moneyOrNull(b.priceOverride) })),
      ranges: testReferenceRanges.map(rangeOut),
      priceHistory: pricing ? priceHistories.map((h) => ({ ...h, changedBy: changers.get(h.changedById) ?? null, oldPrice: moneyOrNull(h.oldPrice), newPrice: money(h.newPrice.toString()) })) : [],
    };
  }

  @Post('tests')
  @RequirePermission('catalog.update')
  async create(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(CreateBody)) b: z.output<typeof CreateBody>, @Meta() meta: RequestMeta) {
    if (!can(a, 'catalog.pricing')) throw AppError.forbidden('PERMISSION_DENIED', 'تحديد سعر التحليل محتاج صلاحية تعديل الأسعار.');
    const row = await this.db.tx(p.tenantId, async (db) => {
      await this.checkRefs(db, b);
      const created = await db.test
        .create({ data: { tenantId: p.tenantId, ...b, slug: slugOf(b.nameEn, b.code) }, select: listSelect })
        .catch((e) => codeTaken(e, 'تحليل'));
      await db.priceHistory.create({ data: { tenantId: p.tenantId, testId: created.id, oldPrice: null, newPrice: b.price, reason: 'سعر أول إضافة', changedById: p.userId } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'catalog.test_create', entityType: 'Test', entityId: created.id, metadata: { code: b.code, price: b.price }, meta }, db);
      return created;
    });
    return listOut(row);
  }

  @Patch('tests/:id')
  @RequirePermission('catalog.update')
  async update(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PatchBody)) b: z.output<typeof PatchBody>, @Meta() meta: RequestMeta) {
    const row = await this.db.tx(p.tenantId, async (db) => {
      const cur = await db.test.findUnique({ where: { id }, select: { resultType: true, code: true, nameEn: true, calculationFormula: true, isOutsourced: true, outsourceLabName: true } });
      if (!cur) throw AppError.notFound();
      const next = { ...cur, ...b };
      if (next.resultType === 'CALCULATED' && !next.calculationFormula) throw AppError.badRequest('FORMULA_REQUIRED', 'التحليل المحسوب محتاج معادلة');
      if (next.isOutsourced && !next.outsourceLabName) throw AppError.badRequest('OUTSOURCE_LAB_REQUIRED', 'اكتب اسم المعمل اللي بيتبعتله');
      if (b.resultType && b.resultType !== cur.resultType && (await db.testReferenceRange.count({ where: { testId: id, status: 'APPROVED' } }))) {
        throw AppError.conflict('RESULT_TYPE_LOCKED', 'التحليل عليه قيم مرجعية معتمدة. وقّفها الأول قبل ما تغيّر نوع النتيجة.');
      }
      await this.checkRefs(db, { ...b, code: next.code }, id);
      const data = { ...b, ...(b.code || b.nameEn ? { slug: slugOf(next.nameEn, next.code) } : {}) };
      const updated = await db.test.update({ where: { id }, data, select: listSelect }).catch((e) => codeTaken(e, 'تحليل'));
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'catalog.test_update', entityType: 'Test', entityId: id, metadata: { fields: Object.keys(b) }, meta }, db);
      return updated;
    });
    return listOut(row);
  }

  @Post('tests/:id/price')
  @RequirePermission('catalog.pricing')
  async setPrice(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PriceBody)) b: z.output<typeof PriceBody>, @Meta() meta: RequestMeta) {
    const row = await this.db.tx(p.tenantId, async (db) => {
      const cur = await db.test.findUnique({ where: { id }, select: { price: true } });
      if (!cur) throw AppError.notFound();
      const old = money(cur.price.toString());
      const updated = await db.test.update({ where: { id }, data: { price: b.price, ...(b.internalCost !== undefined ? { internalCost: b.internalCost } : {}) }, select: listSelect });
      if (old !== b.price) await db.priceHistory.create({ data: { tenantId: p.tenantId, testId: id, oldPrice: old, newPrice: b.price, reason: b.reason, changedById: p.userId } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'catalog.test_price', entityType: 'Test', entityId: id, metadata: { old, new: b.price }, meta }, db);
      return updated;
    });
    return listOut(row);
  }

  /**
   * Availability and price per branch. Rows not sent are left as they are. A branch override needs
   * `catalog.pricing` in that branch; turning a test off in a branch needs `catalog.update` there.
   */
  @Put('tests/:id/branches')
  @RequirePermission('catalog.update')
  async setBranches(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(BranchesBody)) rows: z.output<typeof BranchesBody>, @Meta() meta: RequestMeta) {
    await this.db.tx(p.tenantId, async (db) => {
      if (!(await db.test.count({ where: { id } }))) throw AppError.notFound();
      const ids = [...new Set(rows.map((r) => r.branchId))];
      if (ids.length !== rows.length) throw AppError.badRequest('BRANCH_DUPLICATE', 'نفس الفرع متكرر.');
      if ((await db.branch.count({ where: { id: { in: ids } } })) !== ids.length) throw AppError.badRequest('BRANCH_INVALID', 'فيه فرع مش موجود.');
      const current = new Map((await db.testBranchAvailability.findMany({ where: { testId: id } })).map((r) => [r.branchId, r]));
      for (const r of rows) {
        const before = current.get(r.branchId);
        const oldOverride = moneyOrNull(before?.priceOverride);
        if (!can(a, 'catalog.update', r.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تعدّل الفرع ده.');
        if (oldOverride !== r.priceOverride && !can(a, 'catalog.pricing', r.branchId)) throw AppError.forbidden('PERMISSION_DENIED', 'سعر الفرع محتاج صلاحية تعديل الأسعار.');
        await db.testBranchAvailability.upsert({
          where: { tenantId_testId_branchId: { tenantId: p.tenantId, testId: id, branchId: r.branchId } },
          create: { tenantId: p.tenantId, testId: id, branchId: r.branchId, isAvailable: r.isAvailable, priceOverride: r.priceOverride },
          update: { isAvailable: r.isAvailable, priceOverride: r.priceOverride },
        });
        if (oldOverride !== r.priceOverride && r.priceOverride !== null) {
          await db.priceHistory.create({ data: { tenantId: p.tenantId, testId: id, branchId: r.branchId, oldPrice: oldOverride, newPrice: r.priceOverride, reason: 'سعر خاص بالفرع', changedById: p.userId } });
        }
      }
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'catalog.test_branches', entityType: 'Test', entityId: id, metadata: { branches: rows.map((r) => ({ ...r })) }, meta }, db);
    });
    return this.branchesOf(p.tenantId, id);
  }

  /** Answer choices of an OPTION test. Choices already used in results cannot be removed. */
  @Put('tests/:id/options')
  @RequirePermission('catalog.update')
  async setOptions(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(OptionsBody)) opts: z.output<typeof OptionsBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const t = await db.test.findUnique({ where: { id }, select: { resultType: true } });
      if (!t) throw AppError.notFound();
      if (t.resultType !== 'OPTION') throw AppError.badRequest('NOT_OPTION_TEST', 'الاختيارات للتحاليل اللي نتيجتها اختيار من قايمة بس.');
      const keep = opts.flatMap((o) => (o.id ? [o.id] : []));
      if (keep.length && (await db.testOption.count({ where: { testId: id, id: { in: keep } } })) !== keep.length) throw AppError.badRequest('OPTION_INVALID', 'فيه اختيار مش تبع التحليل ده.');
      const removed = await db.testOption.findMany({ where: { testId: id, id: { notIn: keep } }, select: { id: true } });
      if (removed.length && (await db.result.count({ where: { optionId: { in: removed.map((r) => r.id) } } }))) {
        throw AppError.conflict('OPTION_IN_USE', 'فيه اختيار اتستخدم في نتايج قبل كده ومينفعش يتمسح. عدّل اسمه بدل ما تمسحه.');
      }
      await db.testOption.deleteMany({ where: { testId: id, id: { notIn: keep } } });
      for (const [i, o] of opts.entries()) {
        const data = { valueAr: o.valueAr, valueEn: o.valueEn, isAbnormal: o.isAbnormal, sortOrder: i };
        if (o.id) await db.testOption.update({ where: { id: o.id }, data });
        else await db.testOption.create({ data: { tenantId: p.tenantId, testId: id, ...data } });
      }
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'catalog.test_options', entityType: 'Test', entityId: id, metadata: { count: opts.length }, meta }, db);
      return db.testOption.findMany({ where: { testId: id }, orderBy: { sortOrder: 'asc' }, select: { id: true, valueAr: true, valueEn: true, isAbnormal: true } });
    });
  }

  /** What a branch charges: active tests and packages available there, with the branch price if it has one. */
  @Get('price-list')
  @RequirePermission('catalog.read')
  async priceList(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(PriceListQuery)) q: z.output<typeof PriceListQuery>) {
    if (!can(a, 'catalog.read', q.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشوف أسعار الفرع ده.');
    return this.db.read(p.tenantId, async (db) => {
      if (!(await db.branch.count({ where: { id: q.branchId } }))) throw AppError.notFound();
      const tests = await db.test.findMany({
        where: { isActive: true, NOT: { testBranchAvailabilities: { some: { branchId: q.branchId, isAvailable: false } } } },
        orderBy: { nameEn: 'asc' },
        select: { id: true, code: true, nameAr: true, nameEn: true, price: true, testBranchAvailabilities: { where: { branchId: q.branchId }, select: { priceOverride: true } } },
      });
      const packages = await db.testPackage.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' }, select: { id: true, code: true, nameAr: true, nameEn: true, type: true, price: true } });
      return {
        tests: tests.map(({ price, testBranchAvailabilities: [o], ...t }) => ({ ...t, price: money((o?.priceOverride ?? price).toString()), branchPrice: !!o?.priceOverride })),
        packages: packages.map(({ price, ...x }) => ({ ...x, price: money(price.toString()) })),
      };
    });
  }

  private async branchesOf(tenantId: string, id: string) {
    const rows = await this.db.read(tenantId, (db) => db.testBranchAvailability.findMany({ where: { testId: id }, select: { branchId: true, isAvailable: true, priceOverride: true } }));
    return rows.map((r) => ({ ...r, priceOverride: moneyOrNull(r.priceOverride) }));
  }

  /** Referenced category/specimen/container exist; a formula only names other tests by their code. */
  private async checkRefs(db: TenantClient, b: { categoryId?: string | null; specimenTypeId?: string | null; containerTypeId?: string | null; calculationFormula?: string | null; code?: string }, selfId?: string) {
    if (b.categoryId && !(await db.testCategory.count({ where: { id: b.categoryId } }))) throw AppError.badRequest('CATEGORY_INVALID', 'القسم مش موجود.');
    if (b.specimenTypeId && !(await db.specimenType.count({ where: { id: b.specimenTypeId } }))) throw AppError.badRequest('SPECIMEN_INVALID', 'نوع العينة مش موجود.');
    if (b.containerTypeId && !(await db.containerType.count({ where: { id: b.containerTypeId } }))) throw AppError.badRequest('CONTAINER_INVALID', 'نوع الأنبوبة مش موجود.');
    if (b.calculationFormula) {
      if (!/^[0-9A-Z_{}\-+*/().\s]+$/.test(b.calculationFormula)) throw AppError.badRequest('FORMULA_INVALID', 'المعادلة فيها رموز مش مسموحة. استخدم {CODE} والأرقام و + - * / ( ).');
      const codes = [...b.calculationFormula.matchAll(TOKEN)].map((m) => m[1]!);
      if (!codes.length) throw AppError.badRequest('FORMULA_INVALID', 'المعادلة لازم تستخدم كود تحليل واحد على الأقل بالشكل {CODE}.');
      if (b.code && codes.includes(b.code)) throw AppError.badRequest('FORMULA_INVALID', 'التحليل مينفعش يحسب نفسه.');
      const found = await db.test.findMany({ where: { code: { in: codes }, ...(selfId ? { id: { not: selfId } } : {}) }, select: { code: true } });
      const missing = codes.filter((c) => !found.some((f) => f.code === c));
      if (missing.length) throw AppError.badRequest('FORMULA_INVALID', `أكواد مش موجودة في المعادلة: ${missing.join(', ')}`);
    }
  }
}
