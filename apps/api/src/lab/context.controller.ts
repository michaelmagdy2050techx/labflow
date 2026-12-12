import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { EntitlementService } from '../entitlements/entitlements.service.js';
import { RbacService } from '../rbac/rbac.service.js';
import { AllowInactiveTenant, TenantRoute } from '../tenancy/surface.js';

/**
 * Everything the lab dashboard needs to draw itself for the signed-in staff member: who they are, the lab
 * and its subscription state and plan modules, what they may do and in which branches. Works while the lab is suspended so
 * the dashboard can say why and point to payment.
 */
@ApiTags('staff')
@TenantRoute()
@AllowInactiveTenant()
@Controller('v1/me')
export class ContextController {
  constructor(
    private readonly db: TenantDb,
    private readonly rbac: RbacService,
    private readonly entitlements: EntitlementService,
  ) {}

  @Get('context')
  async context(@CurrentStaff() p: StaffPrincipal) {
    const access = await this.rbac.forUser(p.tenantId, p.userId);
    const labWide = access.owner || access.global.length > 0;
    const plan = await this.entitlements.forTenant(p.tenantId);
    // optional modules the plan includes, so the dashboard hides what the lab has not bought (the API re-checks)
    const modules = Object.entries(plan.features)
      .filter(([k, v]) => k.startsWith('module.') && v.enabled)
      .map(([k]) => k);
    return this.db.read(p.tenantId, async (db) => {
      const [user, lab, subscription, branches, counts] = await Promise.all([
        db.user.findUniqueOrThrow({
          where: { id: p.userId },
          select: { id: true, fullNameAr: true, fullNameEn: true, email: true, phone: true, locale: true, isOwner: true, mfaEnabled: true },
        }),
        db.tenant.findUniqueOrThrow({ where: { id: p.tenantId }, select: { id: true, slug: true, nameAr: true, nameEn: true, status: true, suspensionReason: true, currency: true, timezone: true } }),
        db.subscription.findFirst({
          orderBy: { createdAt: 'desc' },
          select: { status: true, trialEndsAt: true, currentPeriodEnd: true, graceEndsAt: true, plan: { select: { code: true, nameAr: true, nameEn: true } } },
        }),
        db.branch.findMany({
          where: labWide ? {} : { id: { in: Object.keys(access.byBranch) } },
          orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
          select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true },
        }),
        Promise.all([db.branch.count({ where: { isActive: true } }), db.user.count({ where: { isActive: true } }), db.user.count({ where: { isActive: true, passwordHash: null } })]),
      ]);
      return {
        user: { ...user, mfaVerified: p.mfaVerified },
        lab,
        subscription,
        access: { owner: access.owner, global: access.global, byBranch: access.byBranch, requiresMfa: access.requiresMfa },
        branches,
        modules,
        /** signed-in user is a home-collection collector (has their own task list) */
        collector: modules.includes('module.home_collection') && !!(await db.collectorProfile.findFirst({ where: { userId: p.userId }, select: { id: true } })),
        setup: { activeBranches: counts[0], activeStaff: counts[1], staffWithoutPassword: counts[2] },
      };
    });
  }
}
