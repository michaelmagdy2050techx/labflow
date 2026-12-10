import { Injectable, Logger, OnModuleInit, SetMetadata } from '@nestjs/common';
import { AppError } from '../common/app-error.js';
import { PlatformDb } from '../database/platform-db.service.js';
import type { SubscriptionStatus } from '../generated/prisma/enums.js';
import { RedisService } from '../redis/redis.module.js';
import { type BooleanKey, FEATURES, type LimitKey } from './feature-catalog.js';

export interface FeatureValue {
  enabled: boolean;
  /** For limits: null = unlimited. Serialised as string to keep BigInt precision. */
  limit: string | null;
}

export interface Effective {
  subscriptionStatus: SubscriptionStatus | null;
  planCode: string | null;
  features: Record<string, FeatureValue>;
}

const CACHE_TTL = 300;
const key = (tenantId: string): string => `t:${tenantId}:entitlements`;

export const REQUIRED_FEATURE = 'labflow:requiredFeature';
/** Route needs this boolean feature in the tenant's plan (checked by FeatureGuard). */
export const RequireFeature = (feature: BooleanKey): MethodDecorator & ClassDecorator => SetMetadata(REQUIRED_FEATURE, feature);

/**
 * Effective entitlements = unexpired override ?? plan entitlement ?? deny (docs/10 §4).
 * Reads platform-managed rows, so it uses the platform client; results are cached per tenant.
 */
@Injectable()
export class EntitlementService implements OnModuleInit {
  private readonly logger = new Logger('Entitlements');

  constructor(
    private readonly db: PlatformDb,
    private readonly redis: RedisService,
  ) {}

  /** Keeps the Feature table in step with the catalog in code. */
  async onModuleInit(): Promise<void> {
    for (const f of FEATURES) {
      const data = { type: f.type, category: f.category, nameAr: f.nameAr, nameEn: f.nameEn, unit: 'unit' in f ? f.unit : null };
      await this.db.feature.upsert({ where: { key: f.key }, create: { key: f.key, ...data }, update: data });
    }
  }

  async forTenant(tenantId: string): Promise<Effective> {
    const cached = await this.redis.get(key(tenantId));
    if (cached) return JSON.parse(cached) as Effective;
    const eff = await this.compute(tenantId);
    await this.redis.set(key(tenantId), JSON.stringify(eff), 'EX', CACHE_TTL);
    return eff;
  }

  async invalidate(tenantId: string): Promise<void> {
    await this.redis.del(key(tenantId));
  }

  async isEnabled(tenantId: string, feature: BooleanKey): Promise<boolean> {
    return (await this.forTenant(tenantId)).features[feature]?.enabled ?? false;
  }

  async assertFeature(tenantId: string, feature: BooleanKey): Promise<void> {
    if (!(await this.isEnabled(tenantId, feature))) {
      throw AppError.forbidden('FEATURE_NOT_IN_PLAN', 'الميزة دي مش متاحة في باقة المعمل الحالية.');
    }
  }

  /**
   * Throws 402 PLAN_LIMIT_REACHED when `usage + adding` would exceed the limit.
   * Call inside the transaction that performs the action, with usage counted in that transaction.
   */
  async assertWithinLimit(tenantId: string, feature: LimitKey, usage: number | bigint, adding = 1): Promise<void> {
    const v = (await this.forTenant(tenantId)).features[feature];
    if (!v?.enabled) throw new AppError(402, 'PLAN_LIMIT_REACHED', 'وصلت للحد المسموح في باقتك.', { feature, limit: 0, usage: String(usage) });
    if (v.limit === null) return;
    if (BigInt(usage) + BigInt(adding) > BigInt(v.limit)) {
      throw new AppError(402, 'PLAN_LIMIT_REACHED', 'وصلت للحد المسموح في باقتك. رقّي الباقة أو قلّل الاستخدام.', { feature, limit: v.limit, usage: String(usage) });
    }
  }

  /** The plan limit as it applies now: disabled counts as 0, `null` limit means unlimited. */
  async limitOf(tenantId: string, feature: LimitKey): Promise<bigint | null> {
    const v = (await this.forTenant(tenantId)).features[feature];
    if (!v?.enabled) return 0n;
    return v.limit === null ? null : BigInt(v.limit);
  }

  private async compute(tenantId: string): Promise<Effective> {
    const sub = await this.db.subscription.findFirst({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      select: { status: true, plan: { select: { code: true, entitlements: true } } },
    });
    const overrides = await this.db.tenantEntitlementOverride.findMany({
      where: { tenantId, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    });
    const features: Record<string, FeatureValue> = {};
    for (const f of FEATURES) features[f.key] = { enabled: false, limit: null };
    // A lapsed subscription grants nothing; the tenant status gate already limits access.
    const active = sub && !['EXPIRED', 'CANCELLED', 'SUSPENDED'].includes(sub.status);
    if (active) {
      for (const e of sub.plan.entitlements) features[e.featureKey] = { enabled: e.enabled, limit: e.limitValue === null ? null : e.limitValue.toString() };
    }
    for (const o of overrides) features[o.featureKey] = { enabled: o.enabled, limit: o.limitValue === null ? null : o.limitValue.toString() };
    return { subscriptionStatus: sub?.status ?? null, planCode: sub?.plan.code ?? null, features };
  }
}
