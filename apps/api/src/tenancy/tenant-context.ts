import { AsyncLocalStorage } from 'node:async_hooks';
import type { TenantStatus } from '../generated/prisma/enums.js';

export interface ResolvedTenant {
  id: string;
  slug: string;
  status: TenantStatus;
}

/** Which product surface the request's Host belongs to. */
export type Surface = 'marketing' | 'platform' | 'tenant' | 'unknown';

export interface RequestContext {
  host: string;
  surface: Surface;
  tenant: ResolvedTenant | null;
}

const als = new AsyncLocalStorage<RequestContext>();

export const RequestContextStore = {
  run<T>(ctx: RequestContext, fn: () => T): T {
    return als.run(ctx, fn);
  },
  get(): RequestContext | undefined {
    return als.getStore();
  },
  /** The tenant of the current request. Throws if called outside a tenant surface. */
  tenant(): ResolvedTenant {
    const t = als.getStore()?.tenant;
    if (!t) throw new Error('No tenant in the current request context');
    return t;
  },
};
