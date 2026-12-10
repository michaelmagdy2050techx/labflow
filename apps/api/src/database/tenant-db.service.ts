import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { NULLABLE_TENANT_MODELS, TENANT_MODELS } from './tenant-models.generated.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Args = Record<string, unknown>;

/**
 * Forces every operation on a tenant-owned model into one tenant:
 * filters get `tenantId`, written rows get `tenantId` (a client-supplied value is overwritten).
 * Works on the root client and on an interactive transaction client.
 */
export function scopeArgs(model: string | undefined, operation: string, args: Args | undefined, tenantId: string): Args {
  const a: Args = { ...(args ?? {}) };
  if (!model || !(TENANT_MODELS.has(model) || NULLABLE_TENANT_MODELS.has(model))) return a;

  // AND, not overwrite: a caller filtering on another tenant gets nothing back instead of its own rows.
  const scopeWhere = (where: unknown): Args => {
    const w = { ...((where as Args | undefined) ?? {}) };
    const and = w['AND'] === undefined ? [] : Array.isArray(w['AND']) ? (w['AND'] as unknown[]) : [w['AND']];
    w['AND'] = [...and, { tenantId }];
    return w;
  };
  const withTenant = (data: unknown): unknown =>
    Array.isArray(data) ? data.map((d) => ({ ...(d as Args), tenantId })) : { ...(data as Args), tenantId };

  switch (operation) {
    case 'create':
      a['data'] = withTenant(a['data']);
      break;
    case 'createMany':
    case 'createManyAndReturn':
      a['data'] = withTenant(a['data']);
      break;
    case 'upsert':
      a['where'] = scopeWhere(a['where']);
      a['create'] = withTenant(a['create']);
      if (a['update']) a['update'] = withTenant(a['update']);
      break;
    case 'update':
    case 'updateMany':
    case 'updateManyAndReturn':
      a['where'] = scopeWhere(a['where']);
      a['data'] = withTenant(a['data']);
      break;
    default:
      // find*, count, aggregate, groupBy, delete, deleteMany
      a['where'] = scopeWhere(a['where']);
  }
  return a;
}

/** Tenant bound to the transaction currently running (set only inside TenantDb.tx). */
const txTenant = new AsyncLocalStorage<string>();

function extend(base: PrismaClient) {
  return base.$extends({
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          const tenantId = txTenant.getStore();
          // Fail closed: tenant models are reachable only inside tx()/read().
          if (!tenantId) throw new Error(`TenantDb: ${model}.${operation} called outside a tenant transaction`);
          return query(scopeArgs(model, operation, args as Args, tenantId) as never);
        },
      },
    },
  });
}

type Extended = ReturnType<typeof extend>;
/** What tenant code receives: the scoped client without connection/transaction controls. */
export type TenantClient = Omit<Extended, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>;

/**
 * Database access for tenant requests and tenant jobs. Connects as `labflow_app` (RLS enforced).
 * Every call runs in a transaction that sets `app.tenant_id` first, so RLS and the query filter agree;
 * if application code ever forgot the filter, the database would still return no foreign rows.
 */
@Injectable()
export class TenantDb implements OnModuleDestroy {
  private readonly base: PrismaClient;
  private readonly client: Extended;

  constructor(@InjectEnv() env: Env) {
    this.base = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.APP_DATABASE_URL }) });
    this.client = extend(this.base);
  }

  /** Runs `fn` in one interactive transaction bound to `tenantId`. Use for anything that writes. */
  async tx<T>(tenantId: string, fn: (db: TenantClient) => Promise<T>, opts?: { timeout?: number }): Promise<T> {
    assertTenantId(tenantId);
    return this.client.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
        // Prisma queries are lazy (they run on await), so the await must happen inside the scope.
        return txTenant.run(tenantId, async () => await fn(tx as unknown as TenantClient));
      },
      { timeout: opts?.timeout ?? 10_000 },
    );
  }

  /** Read helper: same guarantees as `tx`, for a single query or a few reads. */
  read<T>(tenantId: string, fn: (db: TenantClient) => Promise<T>): Promise<T> {
    return this.tx(tenantId, fn);
  }

  async onModuleDestroy(): Promise<void> {
    await this.base.$disconnect();
  }
}

function assertTenantId(tenantId: string): void {
  if (!UUID.test(tenantId)) throw new Error('TenantDb used without a valid tenant id');
}
