import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { PERMISSION_KEYS, PERMISSIONS } from '../rbac/permission-catalog.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, RbacService } from '../rbac/rbac.service.js';
import { OWNER_ROLE, ROLE_TEMPLATES } from '../rbac/role-templates.js';
import { TenantRoute } from '../tenancy/surface.js';
import { assertCanGrant } from './scope.js';

const permissions = z
  .array(z.string().refine((k) => PERMISSION_KEYS.has(k), 'صلاحية مش معروفة'))
  .max(PERMISSION_KEYS.size)
  .transform((a) => [...new Set(a)]);
const RoleBody = z
  .object({
    nameAr: z.string().trim().min(2).max(80),
    nameEn: z.string().trim().min(2).max(80),
    branchScoped: z.boolean(),
    permissions,
  })
  .strict();
const RolePatch = RoleBody.partial().strict();

const select = {
  id: true, key: true, nameAr: true, nameEn: true, isSystem: true, branchScoped: true,
  rolePermissions: { select: { permissionKey: true } },
  _count: { select: { userRoles: true } },
} as const;
const out = ({ rolePermissions, _count, ...r }: { rolePermissions: { permissionKey: string }[]; _count: { userRoles: number } } & Record<string, unknown>) => ({
  ...r,
  permissions: rolePermissions.map((x) => x.permissionKey).sort(),
  assigned: _count.userRoles,
});

/**
 * The lab's roles. System roles (from templates) can have their permissions edited but not be deleted;
 * OWNER never changes. Nobody can put a permission into a role that they do not hold everywhere.
 */
@ApiTags('roles')
@TenantRoute()
@Controller('v1')
export class RolesController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly rbac: RbacService,
  ) {}

  /** The permission catalog, grouped in the UI by module. */
  @Get('permissions')
  @RequirePermission('employees.read')
  permissions() {
    return PERMISSIONS.map((p) => ({ key: p.key, module: p.module, descriptionAr: p.descriptionAr, descriptionEn: p.descriptionEn, sensitive: !!p.sensitive }));
  }

  @Get('roles')
  @RequirePermission('employees.read')
  async list(@CurrentStaff() p: StaffPrincipal) {
    const rows = await this.db.read(p.tenantId, (db) => db.role.findMany({ orderBy: [{ isSystem: 'desc' }, { createdAt: 'asc' }], select }));
    const order = new Map(ROLE_TEMPLATES.map((t, i) => [t.key, i]));
    return rows.sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99)).map(out);
  }

  @Post('roles')
  @RequirePermission('roles.manage')
  async create(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(RoleBody)) b: z.output<typeof RoleBody>, @Meta() meta: RequestMeta) {
    assertCanGrant(a, b.permissions, 'global');
    const role = await this.db.tx(p.tenantId, async (db) => {
      await this.assertNameFree(db, b.nameAr, b.nameEn);
      const created = await db.role.create({
        data: { tenantId: p.tenantId, key: `CUSTOM_${crypto.randomUUID().slice(0, 8).toUpperCase()}`, nameAr: b.nameAr, nameEn: b.nameEn, branchScoped: b.branchScoped },
        select: { id: true },
      });
      await db.rolePermission.createMany({ data: b.permissions.map((permissionKey) => ({ tenantId: p.tenantId, roleId: created.id, permissionKey })) });
      await this.audit.record(p.tenantId, {
        actorType: 'STAFF', actorId: p.userId, action: 'role.create', entityType: 'Role', entityId: created.id, metadata: { permissions: b.permissions }, meta,
      }, db);
      return db.role.findUniqueOrThrow({ where: { id: created.id }, select });
    });
    return out(role);
  }

  @Put('roles/:id')
  @RequirePermission('roles.manage')
  async update(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(RolePatch)) b: z.output<typeof RolePatch>,
    @Meta() meta: RequestMeta,
  ) {
    const role = await this.db.tx(p.tenantId, async (db) => {
      const current = await db.role.findUnique({ where: { id }, select });
      if (!current) throw AppError.notFound();
      if (current.key === OWNER_ROLE) throw AppError.forbidden('OWNER_IMMUTABLE', 'دور صاحب المعمل عنده كل الصلاحيات ومينفعش يتعدّل.');
      if (current.isSystem && b.branchScoped !== undefined && b.branchScoped !== current.branchScoped) {
        throw AppError.badRequest('SYSTEM_ROLE_SCOPE', 'مينفعش تغيّر نطاق دور أساسي. اعمل دور جديد بدل كده.');
      }
      if (b.branchScoped !== undefined && b.branchScoped !== current.branchScoped && current._count.userRoles) {
        throw AppError.conflict('ROLE_IN_USE', 'الدور ده متدّي لموظفين. شيله منهم الأول قبل ما تغيّر نطاقه.');
      }
      if (b.nameAr || b.nameEn) await this.assertNameFree(db, b.nameAr, b.nameEn, id);
      if (b.permissions) {
        const before = new Set(current.rolePermissions.map((x) => x.permissionKey));
        const after = new Set(b.permissions);
        // Adding and removing both need the permission: otherwise someone could strip a role they cannot fill.
        const changed = [...after].filter((k) => !before.has(k)).concat([...before].filter((k) => !after.has(k)));
        assertCanGrant(a, changed, 'global');
        await db.rolePermission.deleteMany({ where: { roleId: id } });
        await db.rolePermission.createMany({ data: b.permissions.map((permissionKey) => ({ tenantId: p.tenantId, roleId: id, permissionKey })) });
      }
      const { permissions: _p, ...fields } = b;
      if (Object.keys(fields).length) await db.role.update({ where: { id }, data: fields });
      await this.audit.record(p.tenantId, {
        actorType: 'STAFF', actorId: p.userId, action: 'role.update', entityType: 'Role', entityId: id, metadata: { fields: Object.keys(b), permissions: b.permissions }, meta,
      }, db);
      return db.role.findUniqueOrThrow({ where: { id }, select });
    });
    await this.rbac.invalidate(p.tenantId);
    return out(role);
  }

  @Delete('roles/:id')
  @HttpCode(204)
  @RequirePermission('roles.manage')
  async remove(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta): Promise<void> {
    await this.db.tx(p.tenantId, async (db) => {
      const current = await db.role.findUnique({ where: { id }, select });
      if (!current) throw AppError.notFound();
      if (current.isSystem) throw AppError.forbidden('SYSTEM_ROLE', 'الأدوار الأساسية مبتتمسحش. تقدر تعدّل صلاحياتها.');
      if (current._count.userRoles) throw AppError.conflict('ROLE_IN_USE', 'الدور ده متدّي لموظفين. شيله منهم الأول.');
      await db.role.delete({ where: { id } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'role.delete', entityType: 'Role', entityId: id, metadata: { nameEn: current.nameEn }, meta }, db);
    });
    await this.rbac.invalidate(p.tenantId);
  }

  private async assertNameFree(db: TenantClient, nameAr?: string, nameEn?: string, exceptId?: string): Promise<void> {
    const or = [...(nameAr ? [{ nameAr: { equals: nameAr, mode: 'insensitive' as const } }] : []), ...(nameEn ? [{ nameEn: { equals: nameEn, mode: 'insensitive' as const } }] : [])];
    if (!or.length) return;
    if (await db.role.count({ where: { OR: or, ...(exceptId ? { id: { not: exceptId } } : {}) } })) throw AppError.conflict('ROLE_NAME_TAKEN', 'فيه دور تاني بنفس الاسم.');
  }
}
