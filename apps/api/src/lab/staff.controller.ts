import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { SessionService } from '../auth/session.service.js';
import { AppError } from '../common/app-error.js';
import { normalizePhone } from '../common/phone.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { EntitlementService } from '../entitlements/entitlements.service.js';
import { SENSITIVE } from '../rbac/permission-catalog.js';
import { assertFreshMfa, CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, RbacService } from '../rbac/rbac.service.js';
import { OWNER_ROLE } from '../rbac/role-templates.js';
import { TenantRoute } from '../tenancy/surface.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import { assertBranchesInScope, assertCanGrant, lockLimit, scopeOf } from './scope.js';
import { type IssuedLink, SetupLinkService } from './setup-links.service.js';

/**
 * Host (with port) the manager is using, for links back to this lab. The Host header already resolved to
 * this lab; anything that does not match the resolved hostname falls back to it.
 */
function publicHost(req: Request): string {
  const resolved = RequestContextStore.get()!.host;
  const raw = (req.headers.host ?? '').toLowerCase();
  const m = /^([a-z0-9.-]+)(:\d{1,5})?$/.exec(raw);
  return m && m[1] === resolved ? raw : resolved;
}

const RoleAssignment = z.object({ roleId: z.uuid(), branchId: z.uuid().nullable().default(null) }).strict();
const contact = {
  email: z
    .email('الإيميل مش صحيح')
    .max(200)
    .optional()
    .or(z.literal('').transform(() => undefined))
    .transform((v) => v?.toLowerCase() ?? null),
  phone: z
    .string()
    .trim()
    .optional()
    .transform((v, ctx) => {
      if (!v) return null;
      const p = normalizePhone(v);
      if (!p) ctx.addIssue({ code: 'custom', message: 'رقم الموبايل مش صحيح' });
      return p;
    }),
};
const StaffBody = z
  .object({
    fullNameAr: z.string().trim().min(2).max(120),
    fullNameEn: z
      .string()
      .trim()
      .max(120)
      .optional()
      .transform((v) => v || null),
    ...contact,
    branchIds: z.array(z.uuid()).min(1, 'اختار فرع واحد على الأقل').max(100),
    roles: z.array(RoleAssignment).min(1, 'اختار دور واحد على الأقل').max(50),
  })
  .strict()
  .refine((b) => b.email || b.phone, { path: ['email'], message: 'لازم إيميل أو رقم موبايل عشان الموظف يدخل بيه' });
const StaffPatch = z
  .object({
    fullNameAr: z.string().trim().min(2).max(120),
    fullNameEn: z
      .string()
      .trim()
      .max(120)
      .nullable()
      .transform((v) => v || null),
    ...contact,
    branchIds: z.array(z.uuid()).min(1).max(100),
    roles: z.array(RoleAssignment).min(1).max(50),
  })
  .partial()
  .strict();
type StaffInput = z.output<typeof StaffBody>;
type Assignment = z.output<typeof RoleAssignment>;

const select = {
  id: true, fullNameAr: true, fullNameEn: true, email: true, phone: true, isOwner: true, isActive: true, mfaEnabled: true, passwordHash: true,
  lastLoginAt: true, createdAt: true,
  userBranches: { select: { branchId: true } },
  userRoles: { select: { branchId: true, role: { select: { id: true, key: true, nameAr: true, nameEn: true, branchScoped: true } } } },
} as const;
type Row = {
  passwordHash: string | null;
  userBranches: { branchId: string }[];
  userRoles: { branchId: string | null; role: { id: string; key: string; nameAr: string; nameEn: string; branchScoped: boolean } }[];
} & Record<string, unknown>;
const out = ({ passwordHash, userBranches, userRoles, ...u }: Row) => ({
  ...u,
  hasPassword: !!passwordHash,
  branchIds: userBranches.map((b) => b.branchId),
  roles: userRoles.map((r) => ({ roleId: r.role.id, key: r.role.key, nameAr: r.role.nameAr, nameEn: r.role.nameEn, branchId: r.branchId })),
});

/**
 * Lab staff accounts. A manager limited to some branches sees staff of those branches and can only manage
 * staff who work only there and hold no lab-wide role. Nobody can grant a permission they do not hold,
 * change their own roles, or touch the owner's account.
 */
@ApiTags('staff')
@TenantRoute()
@Controller('v1/staff')
export class StaffController {
  constructor(
    private readonly db: TenantDb,
    private readonly entitlements: EntitlementService,
    private readonly audit: AuditService,
    private readonly rbac: RbacService,
    private readonly sessions: SessionService,
    private readonly links: SetupLinkService,
  ) {}

  @Get()
  @RequirePermission('employees.read')
  async list(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access) {
    const scope = scopeOf(a, 'employees.read');
    const rows = await this.db.read(p.tenantId, (db) =>
      db.user.findMany({
        where: scope === 'all' ? {} : { userBranches: { some: { branchId: { in: [...scope] } } } },
        orderBy: [{ isOwner: 'desc' }, { isActive: 'desc' }, { createdAt: 'asc' }],
        select,
      }),
    );
    return rows.map(out);
  }

  @Get(':id')
  @RequirePermission('employees.read')
  async get(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    const row = await this.db.read(p.tenantId, (db) => db.user.findUnique({ where: { id }, select }));
    if (!row) throw AppError.notFound();
    const scope = scopeOf(a, 'employees.read');
    if (scope !== 'all' && !row.userBranches.some((b) => scope.has(b.branchId))) throw AppError.notFound();
    return out(row);
  }

  @Post()
  @RequirePermission('employees.manage')
  async create(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Body(new ZodPipe(StaffBody)) b: StaffInput,
    @Req() req: Request,
    @Meta() meta: RequestMeta,
  ) {
    const branchIds = [...new Set(b.branchIds)];
    assertBranchesInScope(scopeOf(a, 'employees.manage'), branchIds);
    const { user, link, lab } = await this.db.tx(p.tenantId, async (db) => {
      await lockLimit(db, p.tenantId, 'limit.users');
      await this.entitlements.assertWithinLimit(p.tenantId, 'limit.users', await db.user.count({ where: { isActive: true } }));
      await this.assertBranchesActive(db, branchIds);
      await this.assertContactFree(db, b.email, b.phone);
      await this.checkGrant(db, a, req, b.roles, branchIds);
      const created = await db.user.create({
        data: { tenantId: p.tenantId, fullNameAr: b.fullNameAr, fullNameEn: b.fullNameEn, email: b.email, phone: b.phone },
        select: { id: true },
      });
      await this.writeAssignments(db, p.tenantId, created.id, branchIds, b.roles);
      await this.audit.record(p.tenantId, {
        actorType: 'STAFF', actorId: p.userId, action: 'staff.create', entityType: 'User', entityId: created.id,
        metadata: { branchIds, roleIds: b.roles.map((r) => r.roleId) }, meta,
      }, db);
      const link = await this.links.create(db, p.tenantId, created.id, publicHost(req));
      return { user: await db.user.findUniqueOrThrow({ where: { id: created.id }, select }), link, lab: await this.labName(db, p.tenantId) };
    });
    await this.rbac.invalidate(p.tenantId);
    const setup = await this.deliverOrKeep(user, lab, link);
    return { ...out(user), setup };
  }

  @Patch(':id')
  @RequirePermission('employees.manage')
  async update(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(StaffPatch)) b: z.output<typeof StaffPatch>,
    @Req() req: Request,
    @Meta() meta: RequestMeta,
  ) {
    const changesAccess = b.roles !== undefined || b.branchIds !== undefined;
    if (changesAccess && id === p.userId) throw AppError.forbidden('SELF_ACCESS_CHANGE', 'مينفعش تغيّر أدوارك أو فروعك بنفسك.');
    const user = await this.db.tx(p.tenantId, async (db) => {
      const target = await this.manageable(db, a, id, p.userId);
      if (target.isOwner && changesAccess) throw AppError.forbidden('OWNER_IMMUTABLE', 'صاحب المعمل عنده كل الصلاحيات ومينفعش تتغير.');
      if (b.email !== undefined || b.phone !== undefined) {
        const email = b.email === undefined ? target.email : b.email;
        const phone = b.phone === undefined ? target.phone : b.phone;
        if (!email && !phone) throw AppError.badRequest('CONTACT_REQUIRED', 'لازم إيميل أو رقم موبايل عشان الموظف يدخل بيه');
        await this.assertContactFree(db, b.email === undefined ? null : b.email, b.phone === undefined ? null : b.phone, id);
      }
      if (changesAccess) {
        const branchIds = b.branchIds ? [...new Set(b.branchIds)] : target.userBranches.map((x) => x.branchId);
        const roles: Assignment[] = b.roles ?? target.userRoles.map((r) => ({ roleId: r.role.id, branchId: r.branchId }));
        const scope = scopeOf(a, 'employees.manage');
        assertBranchesInScope(scope, branchIds);
        if (b.branchIds) await this.assertBranchesActive(db, branchIds.filter((x) => !target.userBranches.some((t) => t.branchId === x)));
        // Taking a role away needs the same rights as giving it.
        const current: Assignment[] = target.userRoles.map((r) => ({ roleId: r.role.id, branchId: r.branchId }));
        await this.checkGrant(db, a, req, current, target.userBranches.map((x) => x.branchId));
        await this.checkGrant(db, a, req, roles, branchIds);
        await db.userRole.deleteMany({ where: { userId: id } });
        await db.userBranch.deleteMany({ where: { userId: id } });
        await this.writeAssignments(db, p.tenantId, id, branchIds, roles);
      }
      const { roles: _r, branchIds: _b, ...fields } = b;
      if (Object.keys(fields).length) await db.user.update({ where: { id }, data: fields });
      await this.audit.record(p.tenantId, {
        actorType: 'STAFF', actorId: p.userId, action: 'staff.update', entityType: 'User', entityId: id, metadata: { fields: Object.keys(b) }, meta,
      }, db);
      return db.user.findUniqueOrThrow({ where: { id }, select });
    });
    if (changesAccess) await this.rbac.invalidate(p.tenantId);
    return out(user);
  }

  @Post(':id/deactivate')
  @HttpCode(204)
  @RequirePermission('employees.manage')
  async deactivate(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta): Promise<void> {
    if (id === p.userId) throw AppError.forbidden('SELF_DEACTIVATE', 'مينفعش توقف حسابك بنفسك.');
    await this.db.tx(p.tenantId, async (db) => {
      const target = await this.manageable(db, a, id, p.userId);
      if (target.isOwner) throw AppError.forbidden('OWNER_IMMUTABLE', 'مينفعش توقف حساب صاحب المعمل.');
      const res = await db.user.updateMany({ where: { id, isActive: true }, data: { isActive: false } });
      if (!res.count) throw AppError.conflict('STAFF_NOT_ACTIVE', 'الحساب ده موقوف بالفعل.');
      await db.otpChallenge.updateMany({ where: { target: id, purpose: 'PASSWORD_RESET', consumedAt: null }, data: { consumedAt: new Date() } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'staff.deactivate', entityType: 'User', entityId: id, meta }, db);
    });
    await this.sessions.revokeAll({ kind: 'staff', tenantId: p.tenantId }, id);
    await this.rbac.invalidate(p.tenantId);
  }

  @Post(':id/activate')
  @HttpCode(204)
  @RequirePermission('employees.manage')
  async activate(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta): Promise<void> {
    await this.db.tx(p.tenantId, async (db) => {
      await this.manageable(db, a, id, p.userId);
      await lockLimit(db, p.tenantId, 'limit.users');
      await this.entitlements.assertWithinLimit(p.tenantId, 'limit.users', await db.user.count({ where: { isActive: true } }));
      const res = await db.user.updateMany({ where: { id, isActive: false }, data: { isActive: true } });
      if (!res.count) throw AppError.conflict('STAFF_ACTIVE', 'الحساب ده شغال بالفعل.');
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'staff.activate', entityType: 'User', entityId: id, meta }, db);
    });
    await this.rbac.invalidate(p.tenantId);
  }

  /** New one-time link to choose a password (lost password, or the first one expired). Cancels older links. */
  @Post(':id/setup-link')
  @HttpCode(200)
  @RequirePermission('employees.manage')
  async setupLink(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Meta() meta: RequestMeta) {
    if (id === p.userId) throw AppError.forbidden('SELF_SETUP_LINK', 'غيّر كلمة السر بتاعتك من حسابك.');
    const { user, link, lab } = await this.db.tx(p.tenantId, async (db) => {
      const target = await this.manageable(db, a, id, p.userId);
      if (target.isOwner) throw AppError.forbidden('OWNER_IMMUTABLE', 'صاحب المعمل يغيّر كلمة السر بنفسه.');
      if (!target.isActive) throw AppError.conflict('STAFF_NOT_ACTIVE', 'شغّل الحساب الأول.');
      const link = await this.links.create(db, p.tenantId, id, publicHost(req));
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'staff.setup_link', entityType: 'User', entityId: id, meta }, db);
      return { user: target, link, lab: await this.labName(db, p.tenantId) };
    });
    return this.deliverOrKeep(user, lab, link);
  }

  private deliverOrKeep(user: { email: string | null; fullNameAr: string }, lab: string, link: { url: string; expiresAt: Date }): Promise<IssuedLink> {
    return this.links.deliver({ email: user.email, name: user.fullNameAr }, lab, link);
  }

  private async labName(db: TenantClient, tenantId: string): Promise<string> {
    return (await db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { nameAr: true } })).nameAr;
  }

  /** The target account, if the caller may manage it (else 404 for staff outside their branches). */
  private async manageable(db: TenantClient, a: Access, id: string, actorId: string) {
    const target = await db.user.findUnique({ where: { id }, select });
    if (!target) throw AppError.notFound();
    const scope = scopeOf(a, 'employees.manage');
    if (scope !== 'all') {
      if (!target.userBranches.some((b) => scope.has(b.branchId))) throw AppError.notFound();
      const labWide = target.userRoles.some((r) => !r.branchId && !r.role.branchScoped);
      if (labWide || target.userBranches.some((b) => !scope.has(b.branchId))) {
        throw AppError.forbidden('OUT_OF_SCOPE', 'الموظف ده شغال في فروع تانية أو عنده دور على مستوى المعمل، فبيعدّله مدير المعمل.');
      }
    }
    if (target.isOwner && !a.owner && id !== actorId) throw AppError.forbidden('OWNER_IMMUTABLE', 'حساب صاحب المعمل بيعدّله صاحب المعمل بس.');
    return target;
  }

  private async assertBranchesActive(db: TenantClient, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const n = await db.branch.count({ where: { id: { in: ids }, isActive: true } });
    if (n !== ids.length) throw AppError.badRequest('BRANCH_INVALID', 'فيه فرع مش موجود أو موقوف.');
  }

  private async assertContactFree(db: TenantClient, email: string | null, phone: string | null, exceptId?: string): Promise<void> {
    const or = [...(email ? [{ email }] : []), ...(phone ? [{ phone }] : [])];
    if (!or.length) return;
    const n = await db.user.count({ where: { OR: or, ...(exceptId ? { id: { not: exceptId } } : {}) } });
    if (n) throw AppError.conflict('STAFF_CONTACT_TAKEN', 'فيه حساب تاني في المعمل بنفس الإيميل أو الموبايل.');
  }

  /**
   * Every assigned role must exist, must not be OWNER, and may name a branch only if it is branch-scoped and
   * the user works in that branch. The caller must hold each permission where it will apply; giving or taking
   * sensitive permissions also needs a recent two-step verification.
   */
  private async checkGrant(db: TenantClient, a: Access, req: Request, roles: Assignment[], branchIds: string[]): Promise<void> {
    if (!roles.length) return;
    const ids = [...new Set(roles.map((r) => r.roleId))];
    const found = await db.role.findMany({ where: { id: { in: ids } }, select: { id: true, key: true, branchScoped: true, rolePermissions: { select: { permissionKey: true } } } });
    if (found.length !== ids.length) throw AppError.badRequest('ROLE_INVALID', 'فيه دور مش موجود.');
    const byId = new Map(found.map((r) => [r.id, r]));
    const seen = new Set<string>();
    let sensitive = false;
    for (const r of roles) {
      const role = byId.get(r.roleId)!;
      const k = `${r.roleId}:${r.branchId ?? ''}`;
      if (seen.has(k)) throw AppError.badRequest('ROLE_DUPLICATE', 'نفس الدور متكرر.');
      seen.add(k);
      if (role.key === OWNER_ROLE) throw AppError.forbidden('OWNER_IMMUTABLE', 'دور صاحب المعمل مبيتدّاش لحد.');
      if (r.branchId && !role.branchScoped) throw AppError.badRequest('ROLE_NOT_BRANCH_SCOPED', 'الدور ده على مستوى المعمل كله، مش لفرع.');
      if (r.branchId && !branchIds.includes(r.branchId)) throw AppError.badRequest('ROLE_BRANCH_NOT_ASSIGNED', 'الدور مربوط بفرع الموظف مش شغال فيه.');
      const perms = role.rolePermissions.map((x) => x.permissionKey);
      if (perms.some((x) => SENSITIVE.has(x))) sensitive = true;
      assertCanGrant(a, perms, !role.branchScoped ? 'global' : r.branchId ? [r.branchId] : branchIds);
    }
    if (sensitive) assertFreshMfa(req);
  }

  private async writeAssignments(db: TenantClient, tenantId: string, userId: string, branchIds: string[], roles: Assignment[]): Promise<void> {
    await db.userBranch.createMany({ data: branchIds.map((branchId) => ({ tenantId, userId, branchId })) });
    await db.userRole.createMany({ data: roles.map((r) => ({ tenantId, userId, roleId: r.roleId, branchId: r.branchId })) });
  }
}
