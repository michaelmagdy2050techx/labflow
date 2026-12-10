import { CanActivate, createParamDecorator, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppError } from '../common/app-error.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { TenantDb } from '../database/tenant-db.service.js';
import type { PlatformRole } from '../generated/prisma/enums.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import type { AuthKind, PlatformPrincipal, Principal, StaffPrincipal } from './auth.types.js';
import { COOKIES } from './cookies.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';

const PUBLIC = 'labflow:public';
const PLATFORM_ROLES = 'labflow:platformRoles';

/** No session needed (login, refresh, public tenant pages). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC, true);
/** Platform routes restricted to some platform roles. */
export const RequirePlatformRoles = (...roles: PlatformRole[]): MethodDecorator & ClassDecorator => SetMetadata(PLATFORM_ROLES, roles);

export function readAccessToken(req: Request, kind: AuthKind): string | null {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim() || null;
  const c: unknown = req.cookies?.[COOKIES[kind].access];
  return typeof c === 'string' && c.length > 0 ? c : null;
}

/**
 * Global authentication (layer 2). The token audience must match the host's surface, a staff token
 * must carry the tenant resolved from the host, and the session and account are re-checked on every
 * request so revocation and deactivation apply immediately.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
    private readonly platformDb: PlatformDb,
    private readonly tenantDb: TenantDb,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const rc = RequestContextStore.get();
    let principal: Principal | null = null;
    if (rc?.surface === 'platform') principal = await this.platform(req);
    else if (rc?.surface === 'tenant' && rc.tenant) principal = await this.staff(req, rc.tenant.id);
    if (!principal) throw AppError.unauthorized();

    const roles = this.reflector.getAllAndOverride<PlatformRole[] | undefined>(PLATFORM_ROLES, targets);
    if (roles && (principal.kind !== 'platform' || !roles.includes(principal.role))) throw AppError.forbidden();

    req.principal = principal;
    return true;
  }

  private async platform(req: Request): Promise<PlatformPrincipal | null> {
    const token = readAccessToken(req, 'platform');
    const claims = token ? await this.tokens.verifyAccess(token, 'platform') : null;
    if (!claims || claims.tid !== null) return null;
    const session = await this.sessions.findActive({ kind: 'platform' }, claims.sid);
    if (!session || session.subjectId !== claims.sub || !session.mfaVerifiedAt) return null;
    const user = await this.platformDb.platformUser.findUnique({ where: { id: claims.sub }, select: { id: true, role: true, isActive: true } });
    if (!user?.isActive) return null;
    return { kind: 'platform', platformUserId: user.id, role: user.role, sessionId: session.id };
  }

  private async staff(req: Request, tenantId: string): Promise<StaffPrincipal | null> {
    const token = readAccessToken(req, 'staff');
    const claims = token ? await this.tokens.verifyAccess(token, 'staff') : null;
    // a token issued for another lab is worthless here, even if the same person works there
    if (!claims || claims.tid !== tenantId) return null;
    const session = await this.sessions.findActive({ kind: 'staff', tenantId }, claims.sid);
    if (!session || session.subjectId !== claims.sub) return null;
    const user = await this.tenantDb.read(tenantId, (db) =>
      db.user.findUnique({ where: { id: claims.sub }, select: { id: true, isActive: true, isOwner: true } }),
    );
    if (!user?.isActive) return null;
    return { kind: 'staff', tenantId, userId: user.id, sessionId: session.id, isOwner: user.isOwner, mfaVerified: !!session.mfaVerifiedAt, mfaVerifiedAt: session.mfaVerifiedAt ?? null };
  }
}

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const p = ctx.switchToHttp().getRequest<Request>().principal;
  if (!p) throw AppError.unauthorized();
  return p;
});

export const CurrentStaff = createParamDecorator((_: unknown, ctx: ExecutionContext): StaffPrincipal => {
  const p = ctx.switchToHttp().getRequest<Request>().principal;
  if (p?.kind !== 'staff') throw AppError.unauthorized();
  return p;
});

export const CurrentPlatformUser = createParamDecorator((_: unknown, ctx: ExecutionContext): PlatformPrincipal => {
  const p = ctx.switchToHttp().getRequest<Request>().principal;
  if (p?.kind !== 'platform') throw AppError.unauthorized();
  return p;
});
