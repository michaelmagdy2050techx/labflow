import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { EntitlementService } from '../entitlements/entitlements.service.js';
import { FEATURES } from '../entitlements/feature-catalog.js';
import { AllowInactiveTenant, TenantRoute } from '../tenancy/surface.js';

/**
 * The lab's own view of its plan, status and limits. Readable while suspended so the lab can see why
 * and pay. Read-only: tenants never write platform-managed rows (docs/03 §8).
 */
@ApiTags('subscription')
@TenantRoute()
@AllowInactiveTenant()
@Controller('v1/subscription')
export class TenantSubscriptionController {
  constructor(
    private readonly db: TenantDb,
    private readonly entitlements: EntitlementService,
  ) {}

  @Get()
  async get(@CurrentStaff() p: StaffPrincipal) {
    const { sub, tenant, branches, users } = await this.db.read(p.tenantId, async (db) => ({
      sub: await db.subscription.findFirst({
        orderBy: { createdAt: 'desc' },
        select: { status: true, interval: true, currentPeriodEnd: true, trialEndsAt: true, graceEndsAt: true, cancelAtPeriodEnd: true, plan: { select: { code: true, nameAr: true, nameEn: true } } },
      }),
      tenant: await db.tenant.findUniqueOrThrow({ where: { id: p.tenantId }, select: { status: true } }),
      branches: await db.branch.count({ where: { isActive: true } }),
      users: await db.user.count({ where: { isActive: true } }),
    }));
    return {
      tenantStatus: tenant.status,
      subscription: sub,
      entitlements: (await this.entitlements.forTenant(p.tenantId)).features,
      usage: { 'limit.branches': branches, 'limit.users': users },
      /** Names for the keys above, so the dashboard shows the plan without its own copy of the catalog. */
      features: FEATURES.map((f) => ({ key: f.key, category: f.category, nameAr: f.nameAr, nameEn: f.nameEn })),
    };
  }
}
