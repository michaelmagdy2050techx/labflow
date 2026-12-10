import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { seedBranch, seedTenant, type SeededTenant } from '../helpers/tenants.js';
// @ts-expect-error plain JS build script
import { tenantModelsFromSchema } from '../../scripts/tenant-models.mjs';

/** Database-level guarantees (layer 6): they hold even if application code is wrong. */
describe('tenant isolation in the database', () => {
  let t: TestApp;
  let lab1: SeededTenant;
  let lab2: SeededTenant;
  let lab2Branch: { id: string };
  let app: pg.Client;

  beforeAll(async () => {
    t = await createTestApp();
    lab1 = await seedTenant(t.platformDb);
    lab2 = await seedTenant(t.platformDb);
    await seedBranch(t.platformDb, lab1.id, 'L1-MAIN');
    lab2Branch = await seedBranch(t.platformDb, lab2.id, 'L2-MAIN');
    app = new pg.Client({ connectionString: process.env['APP_DATABASE_URL'] });
    await app.connect();
  });

  afterAll(async () => {
    await app.end();
    await t.close();
  });

  async function asTenant<T>(tenantId: string | null, sql: string, params: unknown[] = []): Promise<pg.QueryResult> {
    await app.query('BEGIN');
    try {
      if (tenantId) await app.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      return await app.query(sql, params);
    } finally {
      await app.query('ROLLBACK');
    }
  }

  it('enables and forces RLS on exactly the tenant-owned tables', async () => {
    const { required, nullable } = tenantModelsFromSchema() as { required: string[]; nullable: string[] };
    const res = await t.platformDb.$queryRaw<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity`;
    const withRls = new Set(res.map((r) => r.relname));
    for (const m of [...required, ...nullable, 'Tenant']) expect(withRls, m).toContain(m);
  });

  it('shows no rows at all when no tenant is set (fail closed)', async () => {
    expect((await asTenant(null, 'SELECT * FROM "Branch"')).rowCount).toBe(0);
    expect((await asTenant(null, 'SELECT * FROM "Tenant"')).rowCount).toBe(0);
  });

  it('shows only the current tenant rows, even with an explicit filter on another tenant', async () => {
    const own = await asTenant(lab1.id, 'SELECT "tenantId" FROM "Branch"');
    expect(own.rows.every((r) => r.tenantId === lab1.id)).toBe(true);
    expect(own.rowCount).toBeGreaterThan(0);
    expect((await asTenant(lab1.id, 'SELECT * FROM "Branch" WHERE "tenantId" = $1', [lab2.id])).rowCount).toBe(0);
    expect((await asTenant(lab1.id, 'SELECT * FROM "Tenant" WHERE id = $1', [lab2.id])).rowCount).toBe(0);
  });

  it('refuses to write a row for another tenant', async () => {
    await expect(
      asTenant(lab1.id, `INSERT INTO "Branch"(id,"tenantId",code,"nameAr","nameEn","addressAr","updatedAt")
                         VALUES (gen_random_uuid(), $1, 'X', 'x', 'x', 'x', now())`, [lab2.id]),
    ).rejects.toThrow(/row-level security/);
    await expect(asTenant(lab1.id, `UPDATE "Branch" SET "nameAr" = 'hijacked' WHERE id = $1 RETURNING id`, [lab2Branch.id]))
      .resolves.toMatchObject({ rowCount: 0 });
  });

  it('rejects a cross-tenant reference through the composite foreign key, even for the platform role', async () => {
    await expect(
      t.platformDb.branchWorkingHours.create({
        data: { tenantId: lab1.id, branchId: lab2Branch.id, weekday: 0, opensAt: '08:00', closesAt: '16:00', capacityPerSlot: 4 },
      }),
    ).rejects.toThrow(/foreign key/i);
  });

  it('denies the app role any access to platform-only tables', async () => {
    await expect(asTenant(lab1.id, 'SELECT * FROM "PlatformUser"')).rejects.toThrow(/permission denied/);
    await expect(asTenant(lab1.id, 'SELECT * FROM "PlatformAuditLog"')).rejects.toThrow(/permission denied/);
  });

  it('keeps subscriptions read-only for the app role', async () => {
    await expect(asTenant(lab1.id, `DELETE FROM "Subscription"`)).rejects.toThrow(/permission denied/);
  });

  it('makes audit tables append-only', async () => {
    const row = await t.platformDb.platformAuditLog.create({ data: { action: 'test.event' } });
    await expect(t.platformDb.platformAuditLog.update({ where: { id: row.id }, data: { action: 'changed' } })).rejects.toThrow(/append-only/);
    await expect(t.platformDb.platformAuditLog.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
  });

  describe('TenantDb', () => {
    it('stamps the context tenant on writes, ignoring a forged tenantId', async () => {
      const created = await t.tenantDb.tx(lab1.id, (db) =>
        db.branch.create({ data: { tenantId: lab2.id, code: 'FORGED', nameAr: 'x', nameEn: 'x', addressAr: 'x' } as never }),
      );
      expect(created.tenantId).toBe(lab1.id);
    });

    it('never returns another tenant rows, whatever the filter', async () => {
      const rows = await t.tenantDb.read(lab1.id, (db) => db.branch.findMany({ where: { tenantId: lab2.id } }));
      expect(rows).toEqual([]);
      const byId = await t.tenantDb.read(lab1.id, (db) => db.branch.findUnique({ where: { id: lab2Branch.id } }));
      expect(byId).toBeNull();
      const count = await t.tenantDb.read(lab1.id, (db) => db.branch.count());
      expect(count).toBeGreaterThan(0);
    });

    it('cannot update or delete another tenant row by id', async () => {
      await expect(t.tenantDb.tx(lab1.id, (db) => db.branch.update({ where: { id: lab2Branch.id }, data: { nameAr: 'x' } }))).rejects.toThrow();
      const res = await t.tenantDb.tx(lab1.id, (db) => db.branch.deleteMany({ where: { id: lab2Branch.id } }));
      expect(res.count).toBe(0);
      const still = await t.platformDb.branch.findUnique({ where: { id: lab2Branch.id } });
      expect(still?.nameAr).not.toBe('x');
    });

    it('refuses to run without a valid tenant id', async () => {
      await expect(t.tenantDb.read('', (db) => db.branch.count())).rejects.toThrow(/tenant id/);
    });
  });
});
