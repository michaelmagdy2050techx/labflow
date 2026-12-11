import { CanActivate, createParamDecorator, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppError } from '../common/app-error.js';
import { SENSITIVE, SENSITIVE_MFA_WINDOW_MS } from './permission-catalog.js';
import { type Access, can, RbacService } from './rbac.service.js';

const REQUIRE_PERMISSION = 'requirePermission';

/**
 * The signed-in staff member must hold this permission (or, given several, any one of them) in at least one
 * branch. Branch-level checks (is it allowed in *this* branch?) are done by the service with
 * `can(access, key, branchId)`. Two-step freshness is demanded only when every key the user holds is sensitive.
 */
export const RequirePermission = (...keys: [string, ...string[]]): MethodDecorator & ClassDecorator => SetMetadata(REQUIRE_PERMISSION, keys);

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      access?: Access;
    }
  }
}

export function assertFreshMfa(req: Request): void {
  const p = req.principal;
  const at = p?.kind === 'staff' ? p.mfaVerifiedAt : null;
  if (!at || Date.now() - at.getTime() > SENSITIVE_MFA_WINDOW_MS) {
    throw AppError.forbidden('MFA_REQUIRED', 'العملية دي محتاجة تأكيد بالتحقق بخطوتين. سجل دخول تاني بالكود.');
  }
}

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly rbac: RbacService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const keys = this.reflector.getAllAndOverride<string[] | undefined>(REQUIRE_PERMISSION, [ctx.getHandler(), ctx.getClass()]);
    if (!keys?.length) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const p = req.principal;
    if (p?.kind !== 'staff') throw AppError.forbidden();
    const access = await this.rbac.forUser(p.tenantId, p.userId);
    const held = keys.filter((k) => can(access, k));
    if (!held.length) throw AppError.forbidden('PERMISSION_DENIED', 'مش مسموحلك تعمل ده. كلّم مدير المعمل لو محتاج الصلاحية دي.');
    if (held.every((k) => SENSITIVE.has(k))) assertFreshMfa(req);
    req.access = access;
    return true;
  }
}

/** The caller's resolved access; only on routes with @RequirePermission. */
export const CurrentAccess = createParamDecorator((_: unknown, ctx: ExecutionContext): Access => {
  const a = ctx.switchToHttp().getRequest<Request>().access;
  if (!a) throw new Error('CurrentAccess used on a route without @RequirePermission');
  return a;
});
