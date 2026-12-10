import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { RedisService } from '../redis/redis.module.js';
import { PERMISSION_KEYS, PERMISSIONS } from './permission-catalog.js';
import { MFA_ROLE_KEYS, OWNER_ROLE, ROLE_TEMPLATES } from './role-templates.js';

/**
 * What one staff member may do, resolved from their roles.
 * - `global`: permissions that apply in every branch (non-branch-scoped roles, and owners).
 * - `byBranch`: permissions that apply only in the listed branch (branch-scoped roles).
 * A branch-scoped role assigned without a branch applies in each branch the user is assigned to.
 */
export interface Access {
  userId: string;
  owner: boolean;
  global: string[];
  byBranch: Record<string, string[]>;
  /** Users who must use two-step verification (owners, and holders of roles that require it or of sensitive permissions). */
  requiresMfa: boolean;
}

export function can(a: Access, permission: string, branchId?: string): boolean {
  if (a.owner || a.global.includes(permission)) return true;
  if (branchId) return a.byBranch[branchId]?.includes(permission) ?? false;
  return Object.values(a.byBranch).some((perms) => perms.includes(permission));
}

/** Branches where the permission applies; `'all'` when it applies everywhere. */
export function branchesWith(a: Access, permission: string): 'all' | string[] {
  if (a.owner || a.global.includes(permission)) return 'all';
  return Object.entries(a.byBranch)
    .filter(([, perms]) => perms.includes(permission))
    .map(([b]) => b);
}

type PlatformTx = Parameters<Parameters<PlatformDb['$transaction']>[0]>[0];
const CACHE_TTL = 300;

@Injectable()
export class RbacService implements OnModuleInit {
  private readonly logger = new Logger(RbacService.name);

  constructor(
    private readonly platformDb: PlatformDb,
    private readonly tenantDb: TenantDb,
    private readonly redis: RedisService,
    @InjectEnv() private readonly env: Env,
  ) {}

  async onModuleInit(): Promise<void> {
    for (const p of PERMISSIONS) {
      const data = { module: p.module, descriptionAr: p.descriptionAr, descriptionEn: p.descriptionEn, isSensitive: !!p.sensitive };
      await this.platformDb.permission.upsert({ where: { key: p.key }, create: { key: p.key, ...data }, update: data });
    }
    // A permission removed from the code is removed from every role (RolePermission cascades).
    await this.platformDb.permission.deleteMany({ where: { key: { notIn: [...PERMISSION_KEYS] } } });
    await this.backfill();
  }

  /**
   * Creates any missing system roles for a lab and keeps OWNER complete. Existing non-owner roles are left
   * alone: the lab may have edited them. Runs with the platform role (approval, startup backfill).
   */
  async ensureSystemRoles(tenantId: string, tx: PlatformTx = this.platformDb): Promise<Map<string, string>> {
    const existing = await tx.role.findMany({ where: { tenantId, isSystem: true }, select: { id: true, key: true } });
    const ids = new Map(existing.map((r) => [r.key, r.id]));
    for (const t of ROLE_TEMPLATES) {
      if (ids.has(t.key)) continue;
      const role = await tx.role.create({ data: { tenantId, key: t.key, nameAr: t.nameAr, nameEn: t.nameEn, isSystem: true, branchScoped: t.branchScoped } });
      await tx.rolePermission.createMany({ data: t.permissions.map((permissionKey) => ({ tenantId, roleId: role.id, permissionKey })) });
      ids.set(t.key, role.id);
    }
    const ownerId = ids.get(OWNER_ROLE)!;
    await tx.rolePermission.createMany({ data: [...PERMISSION_KEYS].map((permissionKey) => ({ tenantId, roleId: ownerId, permissionKey })), skipDuplicates: true });
    return ids;
  }

  /** Gives every owner account of the lab the OWNER role (idempotent). */
  async assignOwners(tenantId: string, tx: PlatformTx = this.platformDb): Promise<void> {
    const ids = await this.ensureSystemRoles(tenantId, tx);
    const owners = await tx.user.findMany({ where: { tenantId, isOwner: true }, select: { id: true } });
    for (const o of owners) {
      const has = await tx.userRole.count({ where: { tenantId, userId: o.id, roleId: ids.get(OWNER_ROLE)!, branchId: null } });
      if (!has) await tx.userRole.create({ data: { tenantId, userId: o.id, roleId: ids.get(OWNER_ROLE)! } });
    }
  }

  async forUser(tenantId: string, userId: string): Promise<Access> {
    const key = `t:${tenantId}:access:${await this.version(tenantId)}:${userId}`;
    const cached = await this.redis.get(key);
    if (cached) return JSON.parse(cached) as Access;
    const access = await this.compute(tenantId, userId);
    await this.redis.set(key, JSON.stringify(access), 'EX', CACHE_TTL);
    return access;
  }

  /** Call after any change to roles, role permissions, user roles, user branches or user status. */
  async invalidate(tenantId: string): Promise<void> {
    await this.redis.incr(`t:${tenantId}:accessv`);
  }

  private async version(tenantId: string): Promise<string> {
    return (await this.redis.get(`t:${tenantId}:accessv`)) ?? '0';
  }

  private async compute(tenantId: string, userId: string): Promise<Access> {
    return this.tenantDb.read(tenantId, async (db) => {
      const user = await db.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          isOwner: true,
          userBranches: { select: { branchId: true } },
          userRoles: { select: { branchId: true, role: { select: { key: true, isSystem: true, branchScoped: true, rolePermissions: { select: { permissionKey: true } } } } } },
        },
      });
      const global = new Set<string>();
      const byBranch: Record<string, Set<string>> = {};
      const add = (branchId: string, perms: string[]) => {
        const s = (byBranch[branchId] ??= new Set());
        for (const k of perms) s.add(k);
      };
      let requiresMfa = user.isOwner;
      for (const ur of user.userRoles) {
        const perms = ur.role.rolePermissions.map((x) => x.permissionKey);
        if ((ur.role.isSystem && MFA_ROLE_KEYS.has(ur.role.key)) || perms.some((k) => PERMISSIONS.find((p) => p.key === k)?.sensitive)) requiresMfa = true;
        if (ur.branchId) add(ur.branchId, perms);
        else if (ur.role.branchScoped) for (const b of user.userBranches) add(b.branchId, perms);
        else for (const k of perms) global.add(k);
      }
      return {
        userId,
        owner: user.isOwner,
        global: user.isOwner ? [...PERMISSION_KEYS] : [...global],
        byBranch: Object.fromEntries(Object.entries(byBranch).map(([b, s]) => [b, [...s].filter((k) => !global.has(k))])),
        requiresMfa,
      };
    });
  }

  /** Labs approved before roles existed get their system roles and owner assignment once. */
  private async backfill(): Promise<void> {
    const tenants = await this.platformDb.tenant.findMany({
      where: { status: { notIn: ['PENDING_APPROVAL', 'REJECTED'] }, roles: { none: { key: OWNER_ROLE } } },
      select: { id: true },
    });
    for (const t of tenants) {
      await this.platformDb.$transaction((tx) => this.assignOwners(t.id, tx));
      await this.invalidate(t.id);
    }
    if (tenants.length) this.logger.log(`system roles created for ${tenants.length} lab(s)`);
  }
}
