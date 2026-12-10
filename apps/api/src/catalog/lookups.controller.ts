import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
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
import { CAP_COLORS, Code, codeTaken } from './shared.js';

const names = { nameAr: z.string().trim().min(2).max(120), nameEn: z.string().trim().min(2).max(120) };
const CategoryBody = z.object({ code: Code, ...names, parentId: z.uuid().nullable().default(null), sortOrder: z.number().int().min(0).max(9999).default(0), isActive: z.boolean().default(true) }).strict();
const SpecimenBody = z.object({ code: Code, ...names, isActive: z.boolean().default(true) }).strict();
const ContainerBody = z
  .object({
    code: Code,
    ...names,
    capColor: z.enum(CAP_COLORS).nullable().default(null),
    volumeMl: z
      .string()
      .regex(/^\d{1,4}(\.\d{1,2})?$/, 'الحجم رقم بالملّي')
      .nullable()
      .default(null),
    isActive: z.boolean().default(true),
  })
  .strict();

const catSelect = { id: true, code: true, nameAr: true, nameEn: true, parentId: true, sortOrder: true, isActive: true, _count: { select: { tests: true } } } as const;
const specSelect = { id: true, code: true, nameAr: true, nameEn: true, isActive: true, _count: { select: { tests: true } } } as const;
const contSelect = { id: true, code: true, nameAr: true, nameEn: true, capColor: true, volumeMl: true, isActive: true, _count: { select: { tests: true } } } as const;
const withCount = <T extends { _count: { tests: number } }>({ _count, ...r }: T) => ({ ...r, tests: _count.tests });
const contOut = (r: { volumeMl: { toString(): string } | null; _count: { tests: number } } & Record<string, unknown>) => ({ ...withCount(r), volumeMl: r.volumeMl?.toString() ?? null });

/**
 * The lab's own lists that tests refer to: categories, specimen types and containers. Every lab defines
 * its own; nothing is preloaded.
 */
@ApiTags('catalog')
@TenantRoute()
@Controller('v1/catalog')
export class LookupsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get('categories')
  @RequirePermission('catalog.read')
  async categories(@CurrentStaff() p: StaffPrincipal) {
    return (await this.db.read(p.tenantId, (db) => db.testCategory.findMany({ orderBy: [{ sortOrder: 'asc' }, { nameAr: 'asc' }], select: catSelect }))).map(withCount);
  }

  @Post('categories')
  @RequirePermission('catalog.update')
  async createCategory(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(CategoryBody)) b: z.output<typeof CategoryBody>, @Meta() meta: RequestMeta) {
    return withCount(
      await this.write(p, meta, 'catalog.category_create', 'TestCategory', async (db) => {
        if (b.parentId && !(await db.testCategory.count({ where: { id: b.parentId } }))) throw AppError.badRequest('PARENT_INVALID', 'القسم الرئيسي مش موجود.');
        return db.testCategory.create({ data: { tenantId: p.tenantId, ...b }, select: catSelect }).catch((e) => codeTaken(e, 'قسم'));
      }),
    );
  }

  @Patch('categories/:id')
  @RequirePermission('catalog.update')
  async updateCategory(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CategoryBody.partial().strict())) b: Partial<z.output<typeof CategoryBody>>, @Meta() meta: RequestMeta) {
    return withCount(
      await this.write(p, meta, 'catalog.category_update', 'TestCategory', async (db) => {
        if (!(await db.testCategory.count({ where: { id } }))) throw AppError.notFound();
        if (b.parentId) await this.assertNoCycle(db, id, b.parentId);
        return db.testCategory.update({ where: { id }, data: b, select: catSelect }).catch((e) => codeTaken(e, 'قسم'));
      }),
    );
  }

  @Get('specimen-types')
  @RequirePermission('catalog.read')
  async specimens(@CurrentStaff() p: StaffPrincipal) {
    return (await this.db.read(p.tenantId, (db) => db.specimenType.findMany({ orderBy: { nameAr: 'asc' }, select: specSelect }))).map(withCount);
  }

  @Post('specimen-types')
  @RequirePermission('catalog.update')
  async createSpecimen(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(SpecimenBody)) b: z.output<typeof SpecimenBody>, @Meta() meta: RequestMeta) {
    return withCount(await this.write(p, meta, 'catalog.specimen_create', 'SpecimenType', (db) => db.specimenType.create({ data: { tenantId: p.tenantId, ...b }, select: specSelect }).catch((e) => codeTaken(e, 'نوع عينة'))));
  }

  @Patch('specimen-types/:id')
  @RequirePermission('catalog.update')
  async updateSpecimen(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SpecimenBody.partial().strict())) b: Partial<z.output<typeof SpecimenBody>>, @Meta() meta: RequestMeta) {
    return withCount(
      await this.write(p, meta, 'catalog.specimen_update', 'SpecimenType', async (db) => {
        if (!(await db.specimenType.count({ where: { id } }))) throw AppError.notFound();
        return db.specimenType.update({ where: { id }, data: b, select: specSelect }).catch((e) => codeTaken(e, 'نوع عينة'));
      }),
    );
  }

  @Get('container-types')
  @RequirePermission('catalog.read')
  async containers(@CurrentStaff() p: StaffPrincipal) {
    return (await this.db.read(p.tenantId, (db) => db.containerType.findMany({ orderBy: { nameAr: 'asc' }, select: contSelect }))).map(contOut);
  }

  @Post('container-types')
  @RequirePermission('catalog.update')
  async createContainer(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(ContainerBody)) b: z.output<typeof ContainerBody>, @Meta() meta: RequestMeta) {
    return contOut(await this.write(p, meta, 'catalog.container_create', 'ContainerType', (db) => db.containerType.create({ data: { tenantId: p.tenantId, ...b }, select: contSelect }).catch((e) => codeTaken(e, 'نوع أنبوبة'))));
  }

  @Patch('container-types/:id')
  @RequirePermission('catalog.update')
  async updateContainer(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ContainerBody.partial().strict())) b: Partial<z.output<typeof ContainerBody>>, @Meta() meta: RequestMeta) {
    return contOut(
      await this.write(p, meta, 'catalog.container_update', 'ContainerType', async (db) => {
        if (!(await db.containerType.count({ where: { id } }))) throw AppError.notFound();
        return db.containerType.update({ where: { id }, data: b, select: contSelect }).catch((e) => codeTaken(e, 'نوع أنبوبة'));
      }),
    );
  }

  private write<T extends { id: string }>(p: StaffPrincipal, meta: RequestMeta, action: string, entityType: string, fn: (db: TenantClient) => Promise<T>): Promise<T> {
    return this.db.tx(p.tenantId, async (db) => {
      const row = await fn(db);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action, entityType, entityId: row.id, meta }, db);
      return row;
    });
  }

  private async assertNoCycle(db: TenantClient, id: string, parentId: string): Promise<void> {
    let cur: string | null = parentId;
    for (let i = 0; cur && i < 20; i++) {
      if (cur === id) throw AppError.badRequest('PARENT_INVALID', 'القسم مينفعش يبقى تحت نفسه.');
      const row: { parentId: string | null } | null = await db.testCategory.findUnique({ where: { id: cur }, select: { parentId: true } });
      if (!row) throw AppError.badRequest('PARENT_INVALID', 'القسم الرئيسي مش موجود.');
      cur = row.parentId;
    }
  }
}
