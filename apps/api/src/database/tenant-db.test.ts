import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS build script
import { render, tenantModelsFromSchema } from '../../scripts/tenant-models.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scopeArgs } from './tenant-db.service.js';

const T = '0190f0f0-0000-7000-8000-000000000001';
const OTHER = '0190f0f0-0000-7000-8000-000000000002';

describe('tenant model list', () => {
  it('is up to date with prisma/schema.prisma (run: node scripts/tenant-models.mjs --write)', () => {
    const generated = readFileSync(fileURLToPath(new URL('./tenant-models.generated.ts', import.meta.url)), 'utf8');
    expect(generated).toBe(render(tenantModelsFromSchema()));
  });
});

describe('scopeArgs', () => {
  it('adds the tenant to filters of reads, updates and deletes', () => {
    for (const op of ['findMany', 'findFirst', 'findUnique', 'count', 'deleteMany', 'delete', 'aggregate']) {
      expect(scopeArgs('Branch', op, { where: { code: 'A' } }, T)['where']).toEqual({ code: 'A', AND: [{ tenantId: T }] });
    }
    expect(scopeArgs('Branch', 'findMany', undefined, T)['where']).toEqual({ AND: [{ tenantId: T }] });
    expect(scopeArgs('Branch', 'findMany', { where: { AND: { code: 'A' } } }, T)['where']).toEqual({ AND: [{ code: 'A' }, { tenantId: T }] });
  });

  it('keeps a caller filter on another tenant, so the result is empty rather than redirected', () => {
    expect(scopeArgs('Branch', 'findMany', { where: { tenantId: OTHER } }, T)['where']).toEqual({ tenantId: OTHER, AND: [{ tenantId: T }] });
  });

  it('overwrites a tenantId supplied by the caller on writes', () => {
    expect(scopeArgs('Branch', 'create', { data: { code: 'A', tenantId: OTHER } }, T)['data']).toEqual({ code: 'A', tenantId: T });
    expect(scopeArgs('Branch', 'createMany', { data: [{ tenantId: OTHER }, {}] }, T)['data']).toEqual([{ tenantId: T }, { tenantId: T }]);
    const up = scopeArgs('Branch', 'update', { where: { id: 'x', tenantId: OTHER }, data: { tenantId: OTHER } }, T);
    expect(up['where']).toEqual({ id: 'x', tenantId: OTHER, AND: [{ tenantId: T }] });
    expect(up['data']).toEqual({ tenantId: T });
    const ups = scopeArgs('Branch', 'upsert', { where: { id: 'x' }, create: { tenantId: OTHER }, update: {} }, T);
    expect(ups['create']).toEqual({ tenantId: T });
    expect(ups['where']).toEqual({ id: 'x', AND: [{ tenantId: T }] });
  });

  it('leaves platform models untouched', () => {
    expect(scopeArgs('SubscriptionPlan', 'findMany', { where: { isActive: true } }, T)).toEqual({ where: { isActive: true } });
  });
});
