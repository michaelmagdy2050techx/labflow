import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '../common/app-error.js';
import type { RequestMeta } from '../common/request-meta.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { TenantDb } from '../database/tenant-db.service.js';
import type { AuthSession } from '../generated/prisma/client.js';
import type { SubjectType } from '../generated/prisma/enums.js';
import type { AuthKind } from './auth.types.js';
import { TokenService } from './token.service.js';

export interface IssuedTokens {
  session: AuthSession;
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

/** Where a session lives: platform sessions have no tenant; staff sessions belong to one tenant. */
export type SessionScope = { kind: 'platform' } | { kind: 'staff'; tenantId: string };

const subjectOf = (kind: AuthKind): SubjectType => (kind === 'platform' ? 'PLATFORM_USER' : 'STAFF');
const invalid = (): AppError => AppError.unauthorized('SESSION_INVALID', 'الجلسة انتهت. سجل دخول تاني.');

type SessionTable = {
  create(args: { data: Record<string, unknown> }): Promise<AuthSession>;
  findUnique(args: { where: Record<string, unknown> }): Promise<AuthSession | null>;
  updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
};

/**
 * Sessions with rotating refresh tokens (docs/11 §2). Re-use of a rotated token means it was stolen:
 * every session of that subject is revoked.
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger('Sessions');

  constructor(
    private readonly platformDb: PlatformDb,
    private readonly tenantDb: TenantDb,
    private readonly tokens: TokenService,
    @InjectEnv() private readonly env: Env,
  ) {}

  /** Platform sessions via the platform client (tenantId IS NULL); staff sessions under RLS. */
  private with<T>(scope: SessionScope, fn: (t: SessionTable) => Promise<T>): Promise<T> {
    if (scope.kind === 'platform') return fn(this.platformDb.authSession as unknown as SessionTable);
    return this.tenantDb.tx(scope.tenantId, (db) => fn(db.authSession as unknown as SessionTable));
  }

  private tenantOf(scope: SessionScope): string | null {
    return scope.kind === 'platform' ? null : scope.tenantId;
  }

  private ttl(kind: AuthKind): number {
    return kind === 'platform' ? this.env.PLATFORM_REFRESH_TTL_SECONDS : this.env.STAFF_REFRESH_TTL_SECONDS;
  }

  async create(scope: SessionScope, subjectId: string, meta: RequestMeta, opts: { mfaVerified: boolean }): Promise<IssuedTokens> {
    const refreshToken = this.tokens.newRefreshToken();
    const refreshExpiresAt = new Date(Date.now() + this.ttl(scope.kind) * 1000);
    const session = await this.with(scope, (t) =>
      t.create({
        data: {
          tenantId: this.tenantOf(scope),
          subjectType: subjectOf(scope.kind),
          subjectId,
          refreshTokenHash: this.tokens.hashRefreshToken(refreshToken),
          mfaVerifiedAt: opts.mfaVerified ? new Date() : null,
          expiresAt: refreshExpiresAt,
          ip: meta.ip,
          userAgent: meta.userAgent,
        },
      }),
    );
    const accessToken = await this.tokens.signAccess({ sub: subjectId, sid: session.id, kind: scope.kind, tid: this.tenantOf(scope) });
    return { session, accessToken, refreshToken, refreshExpiresAt };
  }

  async rotate(scope: SessionScope, refreshToken: string, meta: RequestMeta): Promise<IssuedTokens> {
    const existing = await this.findByToken(scope, refreshToken);
    if (!existing) throw invalid();
    if (existing.revokedAt) {
      await this.revokeAll(scope, existing.subjectId);
      this.logger.warn(`Refresh token reuse: ${scope.kind} ${existing.subjectId}`);
      throw AppError.unauthorized('SESSION_REUSED', 'الجلسة دي اتقفلت لأسباب أمنية. سجل دخول تاني.');
    }
    if (existing.expiresAt <= new Date()) throw AppError.unauthorized('SESSION_EXPIRED', 'الجلسة انتهت. سجل دخول تاني.');

    const next = await this.create(scope, existing.subjectId, meta, { mfaVerified: false });
    // carry the MFA timestamp: rotation does not re-verify, but does not lose the earlier verification either
    if (existing.mfaVerifiedAt) {
      await this.with(scope, (t) => t.updateMany({ where: { id: next.session.id }, data: { mfaVerifiedAt: existing.mfaVerifiedAt } }));
      next.session.mfaVerifiedAt = existing.mfaVerifiedAt;
    }
    // conditional update: of two concurrent refreshes with the same token, only one wins
    const won = await this.with(scope, (t) =>
      t.updateMany({ where: { id: existing.id, revokedAt: null }, data: { revokedAt: new Date(), replacedById: next.session.id } }),
    );
    if (won.count === 0) {
      await this.revoke(scope, next.session.id);
      throw invalid();
    }
    return next;
  }

  async findActive(scope: SessionScope, sessionId: string): Promise<AuthSession | null> {
    const s = await this.with(scope, (t) => t.findUnique({ where: { id: sessionId } }));
    if (!s || s.subjectType !== subjectOf(scope.kind) || s.tenantId !== this.tenantOf(scope)) return null;
    if (s.revokedAt || s.expiresAt <= new Date()) return null;
    return s;
  }

  async markMfaVerified(scope: SessionScope, sessionId: string): Promise<void> {
    await this.with(scope, (t) => t.updateMany({ where: { id: sessionId, revokedAt: null }, data: { mfaVerifiedAt: new Date() } }));
  }

  async revoke(scope: SessionScope, sessionId: string): Promise<void> {
    await this.with(scope, (t) => t.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } }));
  }

  async revokeByToken(scope: SessionScope, refreshToken: string): Promise<void> {
    await this.with(scope, (t) =>
      t.updateMany({
        where: { refreshTokenHash: this.tokens.hashRefreshToken(refreshToken), tenantId: this.tenantOf(scope), revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    );
  }

  async revokeAll(scope: SessionScope, subjectId: string): Promise<void> {
    await this.with(scope, (t) =>
      t.updateMany({
        where: { subjectType: subjectOf(scope.kind), subjectId, tenantId: this.tenantOf(scope), revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    );
  }

  private async findByToken(scope: SessionScope, refreshToken: string): Promise<AuthSession | null> {
    const s = await this.with(scope, (t) => t.findUnique({ where: { refreshTokenHash: this.tokens.hashRefreshToken(refreshToken) } }));
    if (!s || s.subjectType !== subjectOf(scope.kind) || s.tenantId !== this.tenantOf(scope)) return null;
    return s;
  }
}
