import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '../common/app-error.js';
import { RequestContextStore, type Surface } from './tenant-context.js';

const SURFACE = 'labflow:surface';
const ALLOW_INACTIVE = 'labflow:allowInactiveTenant';

type Declared = Surface | 'any';

/** Controller/handler is served only on the platform console host. */
export const PlatformRoute = (): ClassDecorator & MethodDecorator => SetMetadata(SURFACE, 'platform');
/** Controller/handler is served only on a tenant host (subdomain or verified custom domain). */
export const TenantRoute = (): ClassDecorator & MethodDecorator => SetMetadata(SURFACE, 'tenant');
/** Public product site on the root domain: plans, lab registration. */
export const MarketingRoute = (): ClassDecorator & MethodDecorator => SetMetadata(SURFACE, 'marketing');
/** Served on every host (health checks, TLS ask endpoint). */
export const AnyHost = (): ClassDecorator & MethodDecorator => SetMetadata(SURFACE, 'any');
/** Tenant route that still works when the tenant is suspended (e.g. reading the subscription to pay). */
export const AllowInactiveTenant = (): MethodDecorator & ClassDecorator => SetMetadata(ALLOW_INACTIVE, true);

const INACTIVE = new Set(['SUSPENDED', 'CANCELLED', 'PENDING_DELETION']);

/**
 * Global guard. Every route must declare its surface; a route on the wrong host answers 404
 * (not 403) so the platform API is invisible on tenant hosts and vice versa.
 */
@Injectable()
export class SurfaceGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const declared = this.reflector.getAllAndOverride<Declared | undefined>(SURFACE, targets);
    if (!declared) throw new Error(`Route ${ctx.getClass().name}.${ctx.getHandler().name} declares no surface`);
    if (declared === 'any') return true;

    const req = RequestContextStore.get();
    if (!req || req.surface !== declared) throw AppError.notFound();

    if (declared === 'tenant' && req.tenant && INACTIVE.has(req.tenant.status)) {
      const allow = this.reflector.getAllAndOverride<boolean>(ALLOW_INACTIVE, targets);
      if (!allow) throw AppError.tenantUnavailable();
    }
    return true;
  }
}
