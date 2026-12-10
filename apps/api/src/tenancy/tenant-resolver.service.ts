import { Injectable } from '@nestjs/common';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { RedisService } from '../redis/redis.module.js';
import type { RequestContext, ResolvedTenant } from './tenant-context.js';

/** Tenants whose host should not resolve at all (looks like an unknown host). */
const HIDDEN = new Set(['PENDING_APPROVAL', 'REJECTED']);

export function normalizeHost(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

@Injectable()
export class TenantResolver {
  constructor(
    @InjectEnv() private readonly env: Env,
    private readonly platformDb: PlatformDb,
    private readonly redis: RedisService,
  ) {}

  /**
   * Host → surface + tenant. Only VERIFIED domains resolve. The client never chooses its tenant:
   * no header, body or query value is consulted.
   */
  async resolve(rawHost: string | undefined): Promise<RequestContext> {
    const host = normalizeHost(rawHost);
    if (host === this.env.PLATFORM_HOST) return { host, surface: 'platform', tenant: null };
    if (host === this.env.TENANT_BASE_DOMAIN || host === `www.${this.env.TENANT_BASE_DOMAIN}`) return { host, surface: 'marketing', tenant: null };
    if (!host) return { host, surface: 'unknown', tenant: null };

    const tenant = await this.lookup(host);
    if (!tenant || HIDDEN.has(tenant.status)) return { host, surface: 'unknown', tenant: null };
    return { host, surface: 'tenant', tenant };
  }

  /** Call after any change to a tenant's domains or status. */
  async invalidate(hosts: string[]): Promise<void> {
    if (hosts.length) await this.redis.del(...hosts.map((h) => this.key(normalizeHost(h))));
  }

  private key(host: string): string {
    return `host:${host}`;
  }

  private async lookup(host: string): Promise<ResolvedTenant | null> {
    const ttl = this.env.TENANT_CACHE_TTL_SECONDS;
    if (ttl > 0) {
      const cached = await this.redis.get(this.key(host));
      if (cached) return cached === 'none' ? null : (JSON.parse(cached) as ResolvedTenant);
    }
    const domain = await this.platformDb.tenantDomain.findUnique({
      where: { hostname: host },
      select: { status: true, tenant: { select: { id: true, slug: true, status: true } } },
    });
    const tenant = domain?.status === 'VERIFIED' ? domain.tenant : null;
    if (ttl > 0) await this.redis.set(this.key(host), tenant ? JSON.stringify(tenant) : 'none', 'EX', ttl);
    return tenant;
  }
}
