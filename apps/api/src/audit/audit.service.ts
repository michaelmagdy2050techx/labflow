import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { RequestMeta } from '../common/request-meta.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import type { ActorType } from '../generated/prisma/enums.js';

export interface TenantAuditEntry {
  actorType: ActorType;
  actorId?: string | null;
  impersonatorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  branchId?: string | null;
  /** Field names or identifiers only — never PHI values. */
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  meta?: RequestMeta;
}

/** Stable JSON: keys sorted at every level, so the hash does not depend on key order. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
}

export function chainHash(prevHash: string | null, row: Record<string, unknown>): string {
  return createHash('sha256').update(prevHash ?? '').update('\n').update(canonical(row)).digest('hex');
}

/**
 * Tenant audit log, hash-chained per tenant (docs/11 §6). Rows are append-only in the database;
 * the chain makes silent deletion or edits detectable by `verifyChain`.
 */
@Injectable()
export class AuditService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly platformDb: PlatformDb,
  ) {}

  /** Writes inside the caller's transaction when given, so the audit row commits with the change. */
  async record(tenantId: string, entry: TenantAuditEntry, db?: TenantClient): Promise<void> {
    if (db) return this.write(db, tenantId, entry);
    await this.tenantDb.tx(tenantId, (tx) => this.write(tx, tenantId, entry));
  }

  private async write(db: TenantClient, tenantId: string, e: TenantAuditEntry): Promise<void> {
    // Serialise writers of one tenant so the chain has a single head.
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`audit:${tenantId}`}, 0))`;
    const last = await db.auditLog.findFirst({ orderBy: [{ at: 'desc' }, { id: 'desc' }], select: { hash: true } });
    const at = new Date();
    const row = {
      tenantId,
      actorType: e.actorType,
      actorId: e.actorId ?? null,
      impersonatorId: e.impersonatorId ?? null,
      action: e.action,
      entityType: e.entityType,
      entityId: e.entityId ?? null,
      branchId: e.branchId ?? null,
      ip: e.meta?.ip ?? null,
      userAgent: e.meta?.userAgent ?? null,
      before: e.before ?? null,
      after: e.after ?? null,
      metadata: e.metadata ?? null,
      at: at.toISOString(),
    };
    const prevHash = last?.hash ?? null;
    await db.auditLog.create({
      data: {
        ...row,
        before: (row.before ?? undefined) as never,
        after: (row.after ?? undefined) as never,
        metadata: (row.metadata ?? undefined) as never,
        at,
        prevHash,
        hash: chainHash(prevHash, row),
      },
    });
  }

  /** Recomputes the whole chain of a tenant. Returns the id of the first broken row, or null. */
  async verifyChain(tenantId: string): Promise<string | null> {
    return this.tenantDb.read(tenantId, async (db) => {
      const rows = await db.auditLog.findMany({ orderBy: [{ at: 'asc' }, { id: 'asc' }] });
      let prev: string | null = null;
      for (const r of rows) {
        const row = {
          tenantId: r.tenantId, actorType: r.actorType, actorId: r.actorId, impersonatorId: r.impersonatorId,
          action: r.action, entityType: r.entityType, entityId: r.entityId, branchId: r.branchId,
          ip: r.ip, userAgent: r.userAgent, before: r.before, after: r.after, metadata: r.metadata,
          at: r.at.toISOString(),
        };
        if (r.prevHash !== prev || r.hash !== chainHash(prev, row)) return r.id;
        prev = r.hash;
      }
      return null;
    });
  }

  async platform(entry: {
    platformUserId?: string | null;
    action: string;
    targetTenantId?: string | null;
    entityType?: string;
    entityId?: string;
    metadata?: Record<string, unknown>;
    meta?: RequestMeta;
  }): Promise<void> {
    await this.platformDb.platformAuditLog.create({
      data: {
        platformUserId: entry.platformUserId ?? null,
        action: entry.action,
        targetTenantId: entry.targetTenantId ?? null,
        entityType: entry.entityType,
        entityId: entry.entityId,
        ip: entry.meta?.ip ?? null,
        userAgent: entry.meta?.userAgent ?? null,
        metadata: (entry.metadata ?? undefined) as never,
      },
    });
  }
}
