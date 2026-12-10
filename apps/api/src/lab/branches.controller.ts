import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { normalizePhone } from '../common/phone.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { EntitlementService } from '../entitlements/entitlements.service.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import type { Access } from '../rbac/rbac.service.js';
import { RbacService } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { assertBranchesInScope, lockLimit, scopeOf } from './scope.js';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || null);
const BranchBody = z
  .object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{0,15}$/, 'الكود حروف إنجليزي وأرقام، لحد 16 حرف'),
    nameAr: z.string().trim().min(2).max(120),
    nameEn: z.string().trim().min(2).max(120),
    addressAr: z.string().trim().min(3).max(300),
    addressEn: optionalText(300),
    phone: z
      .string()
      .trim()
      .optional()
      .transform((v, ctx) => {
        if (!v) return null;
        const p = normalizePhone(v);
        if (!p) ctx.addIssue({ code: 'custom', message: 'رقم التليفون مش صحيح' });
        return p;
      }),
    email: z
      .email()
      .max(200)
      .optional()
      .or(z.literal('').transform(() => undefined))
      .transform((v) => v?.toLowerCase() ?? null),
  })
  .strict();

const select = {
  id: true, code: true, nameAr: true, nameEn: true, addressAr: true, addressEn: true, phone: true, email: true, isActive: true, createdAt: true,
  _count: { select: { userBranches: true } },
} as const;
const out = ({ _count, ...b }: { _count: { userBranches: number } } & Record<string, unknown>) => ({ ...b, staff: _count.userBranches });

/** A lab's branches. Creating and re-activating count against the plan's branch limit. */
@ApiTags('branches')
@TenantRoute()
@Controller('v1/branches')
export class BranchesController {
  constructor(
    private readonly db: TenantDb,
    private readonly entitlements: EntitlementService,
    private readonly audit: AuditService,
    private readonly rbac: RbacService,
  ) {}

  @Get()
  @RequirePermission('branches.read')
  async list(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access) {
    const scope = scopeOf(a, 'branches.read');
    const rows = await this.db.read(p.tenantId, (db) =>
      db.branch.findMany({ where: scope === 'all' ? {} : { id: { in: [...scope] } }, orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }], select }),
    );
    return rows.map(out);
  }

  @Post()
  @RequirePermission('branches.manage')
  async create(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(BranchBody)) b: z.output<typeof BranchBody>, @Meta() meta: RequestMeta) {
    if (scopeOf(a, 'branches.manage') !== 'all') throw AppError.forbidden('OUT_OF_SCOPE', 'إضافة فرع جديد لمدير المعمل بس.');
    const branch = await this.db.tx(p.tenantId, async (db) => {
      if (await db.branch.count({ where: { code: b.code } })) throw AppError.conflict('BRANCH_CODE_TAKEN', 'فيه فرع تاني بنفس الكود.');
      await lockLimit(db, p.tenantId, 'limit.branches');
      await this.entitlements.assertWithinLimit(p.tenantId, 'limit.branches', await db.branch.count({ where: { isActive: true } }));
      const created = await db.branch.create({ data: { tenantId: p.tenantId, ...b }, select });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'branch.create', entityType: 'Branch', entityId: created.id, metadata: { code: b.code }, meta }, db);
      return created;
    });
    return out(branch);
  }

  @Patch(':id')
  @RequirePermission('branches.manage')
  async update(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(BranchBody.partial().strict())) b: Partial<z.output<typeof BranchBody>>,
    @Meta() meta: RequestMeta,
  ) {
    assertBranchesInScope(scopeOf(a, 'branches.manage'), [id]);
    const branch = await this.db.tx(p.tenantId, async (db) => {
      if (!(await db.branch.count({ where: { id } }))) throw AppError.notFound();
      if (b.code && (await db.branch.count({ where: { code: b.code, id: { not: id } } }))) throw AppError.conflict('BRANCH_CODE_TAKEN', 'فيه فرع تاني بنفس الكود.');
      const updated = await db.branch.update({ where: { id }, data: b, select });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'branch.update', entityType: 'Branch', entityId: id, metadata: { fields: Object.keys(b) }, meta }, db);
      return updated;
    });
    return out(branch);
  }

  @Post(':id/deactivate')
  @HttpCode(204)
  @RequirePermission('branches.manage')
  async deactivate(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta): Promise<void> {
    if (scopeOf(a, 'branches.manage') !== 'all') throw AppError.forbidden('OUT_OF_SCOPE', 'إيقاف فرع لمدير المعمل بس.');
    await this.db.tx(p.tenantId, async (db) => {
      const res = await db.branch.updateMany({ where: { id, isActive: true }, data: { isActive: false } });
      if (!res.count) throw AppError.conflict('BRANCH_NOT_ACTIVE', 'الفرع ده موقوف بالفعل أو مش موجود.');
      if (!(await db.branch.count({ where: { isActive: true } }))) throw AppError.conflict('LAST_BRANCH', 'لازم يفضل فرع واحد شغال على الأقل.');
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'branch.deactivate', entityType: 'Branch', entityId: id, meta }, db);
    });
    await this.rbac.invalidate(p.tenantId);
  }

  @Post(':id/activate')
  @HttpCode(204)
  @RequirePermission('branches.manage')
  async activate(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta): Promise<void> {
    if (scopeOf(a, 'branches.manage') !== 'all') throw AppError.forbidden('OUT_OF_SCOPE', 'تشغيل فرع لمدير المعمل بس.');
    await this.db.tx(p.tenantId, async (db) => {
      await lockLimit(db, p.tenantId, 'limit.branches');
      await this.entitlements.assertWithinLimit(p.tenantId, 'limit.branches', await db.branch.count({ where: { isActive: true } }));
      const res = await db.branch.updateMany({ where: { id, isActive: false }, data: { isActive: true } });
      if (!res.count) throw AppError.conflict('BRANCH_ACTIVE', 'الفرع ده شغال بالفعل أو مش موجود.');
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'branch.activate', entityType: 'Branch', entityId: id, meta }, db);
    });
    await this.rbac.invalidate(p.tenantId);
  }
}
