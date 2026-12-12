import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Amount, money } from '../common/money.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { asDate, day, labToday } from '../inventory/stock.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { CODE_RE, isoDay, LIVE_USE, normalizeCode, ruleSelect } from './rules.js';

const Positive = Amount.refine((v) => new Decimal(v).gt(0), 'لازم يكون أكبر من صفر');
const Code = z
  .string()
  .max(60)
  .transform((v) => normalizeCode(v) || null)
  .pipe(z.string().regex(CODE_RE, 'الكود من 3 لـ 32 حرف إنجليزي أو رقم أو شَرطة').nullable());
const Target = z
  .object({ testId: z.uuid().optional(), packageId: z.uuid().optional() })
  .strict()
  .refine((t) => !t.testId !== !t.packageId, 'كل سطر يا تحليل يا باقة');

const Fields = z
  .object({
    nameAr: z.string().trim().min(2, 'اكتب اسم الخصم').max(80, 'الاسم طويل (80 حرف بالكتير)'),
    nameEn: z.string().trim().max(80).transform((v) => v || null).nullable(),
    code: Code.nullable(),
    type: z.enum(['PERCENT', 'FIXED']),
    value: Positive,
    maxAmount: Positive.nullable(),
    minSubtotal: Positive.nullable(),
    maxUses: z.number().int().min(1, 'عدد المرات 1 على الأقل').max(1_000_000).nullable(),
    oncePerPatient: z.boolean(),
    validFrom: day.nullable(),
    validTo: day.nullable(),
    requiresPermission: z.boolean(),
    isActive: z.boolean(),
    targets: z.array(Target).max(200, 'أقصى عدد 200 تحليل وباقة'),
  })
  .strict();
type Terms = z.output<typeof Fields>;
const CreateBody = Fields.partial({
  nameEn: true, code: true, maxAmount: true, minSubtotal: true, maxUses: true, oncePerPatient: true, validFrom: true, validTo: true,
  requiresPermission: true, isActive: true, targets: true,
});
const PatchBody = Fields.partial();
const AvailableQuery = z.object({ branchId: z.uuid() });

/** What a discount means; frozen once any order (even a cancelled one) has used it. */
const TERMS = ['type', 'value', 'maxAmount', 'minSubtotal', 'targets', 'code'] as const;
const TERM_NAMES: Record<(typeof TERMS)[number], string> = { type: 'النوع', value: 'القيمة', maxAmount: 'أقصى مبلغ', minSubtotal: 'الحد الأدنى للطلب', targets: 'التحاليل', code: 'الكود' };

type Rule = NonNullable<Awaited<ReturnType<typeof findRule>>>;

/**
 * Ready-made discounts (docs/01 §6.5): defined once for the whole lab by someone holding `catalog.discounts` on every
 * branch, then picked at reception or applied by code. Each shows how many live orders used it and how much it gave.
 * A used discount keeps its terms; it can be renamed, rescheduled, capped or switched off, never deleted.
 */
@ApiTags('discounts')
@TenantRoute()
@Controller('v1/catalog/discounts')
export class DiscountsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('catalog.discounts')
  async list(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, async (db) => {
      const rows = await db.discount.findMany({ orderBy: { createdAt: 'desc' }, take: 500, select: { ...ruleSelect, createdAt: true, updatedAt: true } });
      const usage = await usageOf(db, rows.map((r) => r.id));
      const today = await labToday(db);
      const names = await targetNames(db, rows.flatMap((r) => r.targets));
      return { items: rows.map((r) => out(r, usage.get(r.id), today, names)) };
    });
  }

  /** Discounts reception can pick for an order in this branch right now (those without a code). */
  @Get('available')
  @RequirePermission('orders.create')
  async available(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(AvailableQuery)) q: z.output<typeof AvailableQuery>) {
    if (!can(a, 'orders.create', q.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تسجل طلبات في الفرع ده.');
    const mayGrant = can(a, 'catalog.discounts', q.branchId);
    return this.db.read(p.tenantId, async (db) => {
      const today = await labToday(db);
      const d = asDate(today);
      const rows = await db.discount.findMany({
        where: {
          isActive: true, code: null, ...(mayGrant ? {} : { requiresPermission: false }),
          AND: [{ OR: [{ validFrom: null }, { validFrom: { lte: d } }] }, { OR: [{ validTo: null }, { validTo: { gte: d } }] }],
        },
        orderBy: { nameAr: 'asc' },
        select: { ...ruleSelect, createdAt: true, updatedAt: true },
      });
      const usage = await usageOf(db, rows.map((r) => r.id));
      const names = await targetNames(db, rows.flatMap((r) => r.targets));
      return {
        items: rows
          .map((r) => out(r, usage.get(r.id), today, names))
          .filter((r) => r.state === 'ACTIVE')
          .map((r) => ({
            id: r.id, nameAr: r.nameAr, type: r.type, value: r.value, maxAmount: r.maxAmount, minSubtotal: r.minSubtotal, oncePerPatient: r.oncePerPatient,
            requiresPermission: r.requiresPermission, validTo: r.validTo, remaining: r.maxUses === null ? null : r.maxUses - r.uses, targets: r.targets,
          })),
      };
    });
  }

  @Post()
  @RequirePermission('catalog.discounts')
  async create(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(CreateBody)) b: z.output<typeof CreateBody>, @Meta() meta: RequestMeta) {
    labWide(a);
    const t: Terms = {
      nameEn: null, code: null, maxAmount: null, minSubtotal: null, maxUses: null, oncePerPatient: false, validFrom: null, validTo: null,
      requiresPermission: false, isActive: true, targets: [], ...b,
    };
    checkTerms(t);
    return this.db.tx(p.tenantId, async (db) => {
      await checkTargets(db, t.targets);
      if (t.code) await codeFree(db, t.code);
      const d = await db.discount.create({
        data: {
          tenantId: p.tenantId, nameAr: t.nameAr, nameEn: t.nameEn, code: t.code, type: t.type, value: t.value, maxAmount: t.maxAmount, minSubtotal: t.minSubtotal,
          maxUses: t.maxUses, oncePerPatient: t.oncePerPatient, validFrom: t.validFrom ? asDate(t.validFrom) : null, validTo: t.validTo ? asDate(t.validTo) : null,
          requiresPermission: t.requiresPermission, isActive: t.isActive, createdById: p.userId,
        },
        select: { id: true },
      });
      if (t.targets.length) await db.discountTarget.createMany({ data: t.targets.map((x) => ({ tenantId: p.tenantId, discountId: d.id, testId: x.testId ?? null, packageId: x.packageId ?? null })) });
      await this.audit.record(
        p.tenantId,
        { actorType: 'STAFF', actorId: p.userId, action: 'discount.create', entityType: 'Discount', entityId: d.id, after: auditView(t), meta },
        db,
      );
      return this.one(db, d.id);
    });
  }

  /** Changes a discount. Its terms stay as they are once an order used it: make a new discount and switch this one off. */
  @Patch(':id')
  @RequirePermission('catalog.discounts')
  async update(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PatchBody)) b: z.output<typeof PatchBody>, @Meta() meta: RequestMeta) {
    labWide(a);
    return this.db.tx(p.tenantId, async (db) => {
      await db.$executeRaw`SELECT 1 FROM "Discount" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const cur = await findRule(db, id);
      if (!cur) throw AppError.notFound();
      const before = termsOf(cur);
      const next: Terms = { ...before, ...b };
      const changed = (Object.keys(b) as (keyof Terms)[]).filter((k) => !same(before[k], next[k]));
      if (!changed.length) return this.one(db, id);
      const frozen = TERMS.filter((k) => changed.includes(k));
      if (frozen.length && (await db.order.count({ where: { discountId: id } })) > 0) {
        throw AppError.conflict(
          'DISCOUNT_LOCKED',
          `الخصم ده اتستخدم في طلبات، فـ${frozen.map((k) => TERM_NAMES[k]).join(' و')} مينفعش يتغير. اعمل خصم جديد بالشروط الجديدة ووقّف ده.`,
          { fields: frozen },
        );
      }
      checkTerms(next);
      if (changed.includes('maxUses') && next.maxUses !== null) {
        const used = await db.order.count({ where: { discountId: id, ...LIVE_USE } });
        if (next.maxUses < used) throw AppError.badRequest('VALIDATION_ERROR', `الخصم اتستخدم ${used} مرة بالفعل، فأقل عدد ينفع ${used}.`, [{ path: 'maxUses', message: `أقل عدد ينفع ${used}` }]);
      }
      if (changed.includes('targets')) {
        await checkTargets(db, next.targets);
        await db.discountTarget.deleteMany({ where: { discountId: id } });
        if (next.targets.length) await db.discountTarget.createMany({ data: next.targets.map((x) => ({ tenantId: p.tenantId, discountId: id, testId: x.testId ?? null, packageId: x.packageId ?? null })) });
      }
      if (changed.includes('code') && next.code) await codeFree(db, next.code, id);
      await db.discount.update({
        where: { id },
        data: {
          nameAr: next.nameAr, nameEn: next.nameEn, code: next.code, type: next.type, value: next.value, maxAmount: next.maxAmount, minSubtotal: next.minSubtotal,
          maxUses: next.maxUses, oncePerPatient: next.oncePerPatient, validFrom: next.validFrom ? asDate(next.validFrom) : null, validTo: next.validTo ? asDate(next.validTo) : null,
          requiresPermission: next.requiresPermission, isActive: next.isActive,
        },
      });
      const pick = (x: Terms) => Object.fromEntries(changed.map((k) => [k, auditView(x)[k]]));
      await this.audit.record(
        p.tenantId,
        { actorType: 'STAFF', actorId: p.userId, action: 'discount.update', entityType: 'Discount', entityId: id, before: pick(before), after: pick(next), meta },
        db,
      );
      return this.one(db, id);
    });
  }

  /** Only a discount no order ever used can be removed; a used one is switched off instead. */
  @Delete(':id')
  @RequirePermission('catalog.discounts')
  async remove(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    labWide(a);
    return this.db.tx(p.tenantId, async (db) => {
      await db.$executeRaw`SELECT 1 FROM "Discount" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const cur = await findRule(db, id);
      if (!cur) throw AppError.notFound();
      const orders = await db.order.count({ where: { discountId: id } });
      if (orders > 0) throw AppError.conflict('DISCOUNT_IN_USE', `الخصم ده اتستخدم في ${orders} طلب فمينفعش يتمسح. وقّفه بدل ما تمسحه.`, { orders });
      await db.discount.delete({ where: { id } });
      await this.audit.record(
        p.tenantId,
        { actorType: 'STAFF', actorId: p.userId, action: 'discount.delete', entityType: 'Discount', entityId: id, before: auditView(termsOf(cur)), meta },
        db,
      );
      return { deleted: true };
    });
  }

  private async one(db: TenantClient, id: string) {
    const r = await findRule(db, id);
    if (!r) throw AppError.notFound();
    const usage = await usageOf(db, [id]);
    return out(r, usage.get(id), await labToday(db), await targetNames(db, r.targets));
  }
}

/** Discounts apply in every branch, so defining them needs the permission on all branches. */
function labWide(a: Access) {
  if (branchesWith(a, 'catalog.discounts') !== 'all') {
    throw AppError.forbidden('OUT_OF_SCOPE', 'الخصومات الجاهزة للمعمل كله، وتعريفها محتاج صلاحية الخصومات على كل الفروع.');
  }
}

function findRule(db: TenantClient, id: string) {
  return db.discount.findUnique({ where: { id }, select: { ...ruleSelect, createdAt: true, updatedAt: true } });
}

/** Cross-field rules the single fields cannot check. */
function checkTerms(t: Terms) {
  const bad = (path: string, message: string) => {
    throw AppError.badRequest('VALIDATION_ERROR', message, [{ path, message }]);
  };
  if (t.type === 'PERCENT' && new Decimal(t.value).gt(100)) bad('value', 'النسبة من 1 لـ 100');
  if (t.maxAmount !== null && t.type !== 'PERCENT') bad('maxAmount', 'أقصى مبلغ للخصم بالنسبة بس؛ الخصم بمبلغ ثابت قيمته معروفة');
  if (t.validFrom && t.validTo && t.validTo < t.validFrom) bad('validTo', 'آخر يوم لازم يكون بعد أول يوم أو نفسه');
  const keys = t.targets.map((x) => x.testId ?? `p:${x.packageId}`);
  if (new Set(keys).size !== keys.length) bad('targets', 'فيه تحليل أو باقة متكررة');
}

/** Every target must be one of this lab's tests or packages (another lab's id is simply unknown here). */
async function checkTargets(db: TenantClient, targets: Terms['targets']) {
  const testIds = targets.flatMap((x) => (x.testId ? [x.testId] : []));
  const packageIds = targets.flatMap((x) => (x.packageId ? [x.packageId] : []));
  const [tests, packages] = [await db.test.count({ where: { id: { in: testIds } } }), await db.testPackage.count({ where: { id: { in: packageIds } } })];
  if (tests !== testIds.length || packages !== packageIds.length) throw AppError.badRequest('TARGET_INVALID', 'فيه تحليل أو باقة مش موجودة في دليل المعمل.');
}

async function codeFree(db: TenantClient, code: string, except?: string) {
  const other = await db.discount.findFirst({ where: { code, ...(except ? { id: { not: except } } : {}) }, select: { nameAr: true } });
  if (other) throw AppError.conflict('CODE_TAKEN', `الكود ${code} مستخدم في خصم «${other.nameAr}».`);
}

/** Live uses (cancelled orders give theirs back), what they took off, and whether any order at all used the discount. */
async function usageOf(db: TenantClient, ids: string[]) {
  const live = await db.order.groupBy({ by: ['discountId'], where: { discountId: { in: ids }, ...LIVE_USE }, _count: { _all: true }, _sum: { discountTotal: true } });
  const any = await db.order.groupBy({ by: ['discountId'], where: { discountId: { in: ids } }, _count: { _all: true } });
  const m = new Map<string, { uses: number; given: string; orders: number }>();
  for (const x of any) m.set(x.discountId!, { uses: 0, given: '0.00', orders: x._count._all });
  for (const x of live) m.set(x.discountId!, { ...m.get(x.discountId!)!, uses: x._count._all, given: money((x._sum.discountTotal ?? 0).toString()) });
  return m;
}

async function targetNames(db: TenantClient, targets: { testId: string | null; packageId: string | null }[]) {
  const testIds = [...new Set(targets.flatMap((t) => (t.testId ? [t.testId] : [])))];
  const packageIds = [...new Set(targets.flatMap((t) => (t.packageId ? [t.packageId] : [])))];
  const tests = testIds.length ? await db.test.findMany({ where: { id: { in: testIds } }, select: { id: true, code: true, nameAr: true } }) : [];
  const packages = packageIds.length ? await db.testPackage.findMany({ where: { id: { in: packageIds } }, select: { id: true, code: true, nameAr: true } }) : [];
  return new Map([...tests, ...packages].map((x) => [x.id, { code: x.code, nameAr: x.nameAr }]));
}

function termsOf(r: Rule): Terms {
  const m = (v: { toString(): string } | null) => (v === null ? null : money(v.toString()));
  return {
    nameAr: r.nameAr, nameEn: r.nameEn, code: r.code, type: r.type, value: money(r.value.toString()), maxAmount: m(r.maxAmount), minSubtotal: m(r.minSubtotal),
    maxUses: r.maxUses, oncePerPatient: r.oncePerPatient, validFrom: isoDay(r.validFrom), validTo: isoDay(r.validTo), requiresPermission: r.requiresPermission,
    isActive: r.isActive, targets: r.targets.map((t) => (t.testId ? { testId: t.testId } : { packageId: t.packageId! })),
  };
}

const targetKey = (t: Terms['targets'][number]) => t.testId ?? `p:${t.packageId}`;
function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    const x = (a as Terms['targets']).map(targetKey).sort();
    const y = (b as Terms['targets']).map(targetKey).sort();
    return x.length === y.length && x.every((k, i) => k === y[i]);
  }
  return a === b;
}

const auditView = (t: Terms) => ({ ...t, targets: t.targets.map(targetKey) });

/** OFF: switched off; SCHEDULED/EXPIRED: outside its days; USED_UP: no uses left; ACTIVE: can be applied today. */
function stateOf(r: Rule, uses: number, today: string): 'OFF' | 'SCHEDULED' | 'EXPIRED' | 'USED_UP' | 'ACTIVE' {
  if (!r.isActive) return 'OFF';
  const from = isoDay(r.validFrom);
  const to = isoDay(r.validTo);
  if (from && today < from) return 'SCHEDULED';
  if (to && today > to) return 'EXPIRED';
  if (r.maxUses !== null && uses >= r.maxUses) return 'USED_UP';
  return 'ACTIVE';
}

function out(r: Rule, u: { uses: number; given: string; orders: number } | undefined, today: string, names: Map<string, { code: string; nameAr: string }>) {
  const t = termsOf(r);
  const uses = u?.uses ?? 0;
  return {
    id: r.id, ...t, createdAt: r.createdAt, updatedAt: r.updatedAt,
    targets: r.targets.map((x) => ({ testId: x.testId, packageId: x.packageId, ...(names.get((x.testId ?? x.packageId)!) ?? { code: '', nameAr: '' }) })),
    uses, given: u?.given ?? '0.00', locked: (u?.orders ?? 0) > 0, state: stateOf(r, uses, today),
  };
}
