import type { TenantClient } from '../database/tenant-db.service.js';

/**
 * Next number of a per-lab counter (patients, orders, invoices…). Atomic: concurrent callers never get the
 * same value. Call inside the transaction that uses the number, so a rollback does not burn it.
 */
export async function nextSequence(db: TenantClient, tenantId: string, scope: string, period = 'all'): Promise<bigint> {
  const rows = await db.$queryRaw<{ value: bigint }[]>`
    INSERT INTO "TenantSequence" ("tenantId", "scope", "period", "value") VALUES (${tenantId}::uuid, ${scope}, ${period}, 1)
    ON CONFLICT ("tenantId", "scope", "period") DO UPDATE SET "value" = "TenantSequence"."value" + 1
    RETURNING "value"`;
  return rows[0]!.value;
}
