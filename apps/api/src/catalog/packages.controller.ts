import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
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
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { Code, codeTaken, optText, slugOf } from './shared.js';

const Fields = {
  type: z.enum(['PACKAGE', 'PANEL', 'PROFILE']).default('PACKAGE'),
  code: Code,
  nameAr: z.string().trim().min(2).max(160),
  nameEn: z.string().trim().min(2).max(160),
  descriptionAr: optText(2000),
  descriptionEn: optText(2000),
  isOrderableOnline: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  testIds: z.array(z.uuid()).min(2, 'الباقة لازم يكون فيها تحليلين على الأقل').max(200),
};
const CreateBody = z.object({ ...Fields, price: Amount }).strict();
const PatchBody = z
  .object({
    type: Fields.type.optional(),
    code: Fields.code.optional(),
    nameAr: Fields.nameAr.optional(),
    nameEn: Fields.nameEn.optional(),
    descriptionAr: Fields.descriptionAr,
    descriptionEn: Fields.descriptionEn,
    isOrderableOnline: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
    testIds: Fields.testIds.optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
const PriceBody = z.object({ price: Amount, reason: z.string().trim().min(3, 'اكتب سبب تغيير السعر').max(300) }).strict();

const select = {
  id: true, type: true, code: true, nameAr: true, nameEn: true, descriptionAr: true, descriptionEn: true, price: true, isOrderableOnline: true,
  isActive: true, sortOrder: true,
  testPackageItems: { orderBy: { sortOrder: 'asc' as const }, select: { test: { select: { id: true, code: true, nameAr: true, nameEn: true, price: true, isActive: true } } } },
} as const;
type Row = {
  price: { toString(): string };
  testPackageItems: { test: { id: string; code: string; nameAr: string; nameEn: string; price: { toString(): string }; isActive: boolean } }[];
} & Record<string, unknown>;
const out = ({ price, testPackageItems, ...p }: Row) => {
  const tests = testPackageItems.map(({ test }) => ({ ...test, price: money(test.price.toString()) }));
  return { ...p, price: money(price.toString()), tests, itemsTotal: money(tests.reduce((s, t) => s.plus(t.price), new Decimal(0))) };
};

/** Packages, panels and profiles: several tests sold together at one price. */
@ApiTags('catalog')
@TenantRoute()
@Controller('v1/catalog/packages')
export class PackagesController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('catalog.read')
  async list(@CurrentStaff() p: StaffPrincipal) {
    return (await this.db.read(p.tenantId, (db) => db.testPackage.findMany({ orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { nameEn: 'asc' }], select }))).map(out);
  }

  @Post()
  @RequirePermission('catalog.update')
  async create(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(CreateBody)) b: z.output<typeof CreateBody>, @Meta() meta: RequestMeta) {
    if (!can(a, 'catalog.pricing')) throw AppError.forbidden('PERMISSION_DENIED', 'تحديد سعر الباقة محتاج صلاحية تعديل الأسعار.');
    const { testIds, ...data } = b;
    const row = await this.db.tx(p.tenantId, async (db) => {
      await this.assertTests(db, testIds);
      const created = await db.testPackage.create({ data: { tenantId: p.tenantId, ...data, slug: slugOf(b.nameEn, b.code) }, select: { id: true } }).catch((e) => codeTaken(e, 'باقة'));
      await this.writeItems(db, p.tenantId, created.id, testIds);
      await db.priceHistory.create({ data: { tenantId: p.tenantId, packageId: created.id, oldPrice: null, newPrice: b.price, reason: 'سعر أول إضافة', changedById: p.userId } });
      await this.log(db, p, meta, 'catalog.package_create', created.id, { code: b.code, price: b.price, tests: testIds.length });
      return db.testPackage.findUniqueOrThrow({ where: { id: created.id }, select });
    });
    return out(row);
  }

  @Patch(':id')
  @RequirePermission('catalog.update')
  async update(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PatchBody)) b: z.output<typeof PatchBody>, @Meta() meta: RequestMeta) {
    const { testIds, ...data } = b;
    const row = await this.db.tx(p.tenantId, async (db) => {
      const cur = await db.testPackage.findUnique({ where: { id }, select: { code: true, nameEn: true } });
      if (!cur) throw AppError.notFound();
      if (testIds) {
        await this.assertTests(db, testIds);
        await db.testPackageItem.deleteMany({ where: { packageId: id } });
        await this.writeItems(db, p.tenantId, id, testIds);
      }
      const slug = data.code || data.nameEn ? { slug: slugOf(data.nameEn ?? cur.nameEn, data.code ?? cur.code) } : {};
      if (Object.keys(data).length) await db.testPackage.update({ where: { id }, data: { ...data, ...slug } }).catch((e) => codeTaken(e, 'باقة'));
      await this.log(db, p, meta, 'catalog.package_update', id, { fields: Object.keys(b) });
      return db.testPackage.findUniqueOrThrow({ where: { id }, select });
    });
    return out(row);
  }

  @Post(':id/price')
  @RequirePermission('catalog.pricing')
  async setPrice(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PriceBody)) b: z.output<typeof PriceBody>, @Meta() meta: RequestMeta) {
    const row = await this.db.tx(p.tenantId, async (db) => {
      const cur = await db.testPackage.findUnique({ where: { id }, select: { price: true } });
      if (!cur) throw AppError.notFound();
      const old = money(cur.price.toString());
      await db.testPackage.update({ where: { id }, data: { price: b.price } });
      if (old !== b.price) await db.priceHistory.create({ data: { tenantId: p.tenantId, packageId: id, oldPrice: old, newPrice: b.price, reason: b.reason, changedById: p.userId } });
      await this.log(db, p, meta, 'catalog.package_price', id, { old, new: b.price });
      return db.testPackage.findUniqueOrThrow({ where: { id }, select });
    });
    return out(row);
  }

  private async assertTests(db: TenantClient, ids: string[]): Promise<void> {
    if (new Set(ids).size !== ids.length) throw AppError.badRequest('TEST_DUPLICATE', 'نفس التحليل متكرر في الباقة.');
    const n = await db.test.count({ where: { id: { in: ids }, isActive: true } });
    if (n !== ids.length) throw AppError.badRequest('TEST_INVALID', 'فيه تحليل مش موجود أو موقوف.');
  }

  private async writeItems(db: TenantClient, tenantId: string, packageId: string, ids: string[]): Promise<void> {
    await db.testPackageItem.createMany({ data: ids.map((testId, sortOrder) => ({ tenantId, packageId, testId, sortOrder })) });
  }

  private log(db: TenantClient, p: StaffPrincipal, meta: RequestMeta, action: string, id: string, metadata?: Record<string, unknown>) {
    return this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action, entityType: 'TestPackage', entityId: id, metadata, meta }, db);
  }
}
