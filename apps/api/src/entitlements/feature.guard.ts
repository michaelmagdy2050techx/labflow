import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import type { BooleanKey } from './feature-catalog.js';
import { EntitlementService, REQUIRED_FEATURE } from './entitlements.service.js';

/** Layer 3: a tenant route marked @RequireFeature only runs if the lab's plan includes it. */
@Injectable()
export class FeatureGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly entitlements: EntitlementService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const feature = this.reflector.getAllAndOverride<BooleanKey | undefined>(REQUIRED_FEATURE, [ctx.getHandler(), ctx.getClass()]);
    if (!feature) return true;
    await this.entitlements.assertFeature(RequestContextStore.tenant().id, feature);
    return true;
  }
}
