import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { PlatformPrincipal } from '../auth/auth.types.js';
import { CurrentPlatformUser, RequirePlatformRoles } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { EntitlementService } from '../entitlements/entitlements.service.js';
import { FEATURE_KEYS } from '../entitlements/feature-catalog.js';
import { PlatformRoute } from '../tenancy/surface.js';
import { money } from './subscriptions.service.js';

const PlanBody = z
  .object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{1,30}$/, 'الكود حروف إنجليزي كابيتال وأرقام'),
    nameAr: z.string().trim().min(1).max(100),
    nameEn: z.string().trim().min(1).max(100),
    descriptionAr: z.string().trim().max(500).optional(),
    descriptionEn: z.string().trim().max(500).optional(),
    trialDays: z.number().int().min(0).max(90),
    isPublic: z.boolean(),
    isActive: z.boolean(),
    sortOrder: z.number().int().min(0).max(1000),
  })
  .strict();

const PriceBody = z
  .object({
    interval: z.enum(['MONTHLY', 'ANNUAL']),
    currency: z.string().regex(/^[A-Z]{3}$/),
    amount: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/, 'المبلغ رقم بحد أقصى خانتين عشريتين'),
  })
  .strict();

const EntitlementsBody = z
  .array(
    z.object({ featureKey: z.string(), enabled: z.boolean(), limitValue: z.string().regex(/^\d{1,15}$/).nullable() }).strict(),
  )
  .max(100);

export const serializePlan = (p: {
  id: string; code: string; nameAr: string; nameEn: string; descriptionAr: string | null; descriptionEn: string | null;
  trialDays: number; isPublic: boolean; isActive: boolean; sortOrder: number;
  prices: { id: string; interval: string; currency: string; amount: { toString(): string }; isActive: boolean }[];
  entitlements: { featureKey: string; enabled: boolean; limitValue: bigint | null }[];
}) => ({
  ...p,
  prices: p.prices.map((x) => ({ id: x.id, interval: x.interval, currency: x.currency, amount: money(x.amount.toString()), isActive: x.isActive })),
  entitlements: p.entitlements.map((e) => ({ featureKey: e.featureKey, enabled: e.enabled, limitValue: e.limitValue === null ? null : e.limitValue.toString() })),
});

const include = { prices: { orderBy: { createdAt: 'desc' as const } }, entitlements: true };

/** Plans, prices and the entitlement matrix are data edited here, never constants in code. */
@ApiTags('platform-plans')
@PlatformRoute()
@Controller('v1/platform')
export class PlansController {
  constructor(
    private readonly db: PlatformDb,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
  ) {}

  @Get('features')
  features() {
    return this.db.feature.findMany({ orderBy: [{ category: 'asc' }, { key: 'asc' }] });
  }

  @Get('plans')
  async list() {
    const plans = await this.db.subscriptionPlan.findMany({ orderBy: { sortOrder: 'asc' }, include });
    return plans.map(serializePlan);
  }

  @Post('plans')
  @RequirePlatformRoles('SUPER_ADMIN')
  async create(@Body(new ZodPipe(PlanBody)) body: z.infer<typeof PlanBody>, @CurrentPlatformUser() p: PlatformPrincipal) {
    const plan = await this.db.subscriptionPlan.create({ data: body, include });
    await this.audit.platform({ platformUserId: p.platformUserId, action: 'plan.create', entityType: 'SubscriptionPlan', entityId: plan.id, metadata: { code: plan.code } });
    return serializePlan(plan);
  }

  @Patch('plans/:id')
  @RequirePlatformRoles('SUPER_ADMIN')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PlanBody.partial().strict())) body: Partial<z.infer<typeof PlanBody>>, @CurrentPlatformUser() p: PlatformPrincipal) {
    const plan = await this.db.subscriptionPlan.update({ where: { id }, data: body, include });
    await this.audit.platform({ platformUserId: p.platformUserId, action: 'plan.update', entityType: 'SubscriptionPlan', entityId: id, metadata: { fields: Object.keys(body) } });
    await this.invalidatePlanTenants(id);
    return serializePlan(plan);
  }

  /** A new price replaces the active one for the same interval and currency; old prices stay for history. */
  @Post('plans/:id/prices')
  @RequirePlatformRoles('SUPER_ADMIN')
  async addPrice(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PriceBody)) body: z.infer<typeof PriceBody>, @CurrentPlatformUser() p: PlatformPrincipal) {
    await this.db.subscriptionPlan.findUniqueOrThrow({ where: { id } });
    const price = await this.db.$transaction(async (tx) => {
      await tx.planPrice.updateMany({ where: { planId: id, interval: body.interval, currency: body.currency, isActive: true }, data: { isActive: false } });
      return tx.planPrice.create({ data: { planId: id, interval: body.interval, currency: body.currency, amount: money(body.amount) } });
    });
    await this.audit.platform({ platformUserId: p.platformUserId, action: 'plan.price', entityType: 'PlanPrice', entityId: price.id, metadata: { ...body, amount: money(body.amount) } });
    return { id: price.id, interval: price.interval, currency: price.currency, amount: money(price.amount.toString()), isActive: price.isActive };
  }

  @Put('plans/:id/entitlements')
  @RequirePlatformRoles('SUPER_ADMIN')
  async setEntitlements(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(EntitlementsBody)) body: z.infer<typeof EntitlementsBody>, @CurrentPlatformUser() p: PlatformPrincipal) {
    const unknown = body.filter((e) => !FEATURE_KEYS.has(e.featureKey)).map((e) => e.featureKey);
    if (unknown.length) throw AppError.badRequest('UNKNOWN_FEATURE', 'فيه ميزة مش معروفة.', unknown);
    await this.db.subscriptionPlan.findUniqueOrThrow({ where: { id } });
    await this.db.$transaction([
      this.db.planEntitlement.deleteMany({ where: { planId: id } }),
      this.db.planEntitlement.createMany({ data: body.map((e) => ({ planId: id, featureKey: e.featureKey, enabled: e.enabled, limitValue: e.limitValue === null ? null : BigInt(e.limitValue) })) }),
    ]);
    await this.audit.platform({ platformUserId: p.platformUserId, action: 'plan.entitlements', entityType: 'SubscriptionPlan', entityId: id, metadata: { count: body.length } });
    await this.invalidatePlanTenants(id);
    const plan = await this.db.subscriptionPlan.findUniqueOrThrow({ where: { id }, include });
    return serializePlan(plan);
  }

  private async invalidatePlanTenants(planId: string): Promise<void> {
    const subs = await this.db.subscription.findMany({ where: { planId }, select: { tenantId: true }, distinct: ['tenantId'] });
    await Promise.all(subs.map((s) => this.entitlements.invalidate(s.tenantId)));
  }
}
