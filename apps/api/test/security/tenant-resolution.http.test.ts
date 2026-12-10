import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { seedTenant, type SeededTenant } from '../helpers/tenants.js';

/** Layer 1: the tenant comes from the Host header only. */
describe('tenant resolution over HTTP', () => {
  let t: TestApp;
  let lab1: SeededTenant;
  let lab2: SeededTenant;
  const get = (host: string, path = '/api/v1/public/tenant') => request(t.app.getHttpServer()).get(path).set('Host', host);

  beforeAll(async () => {
    t = await createTestApp();
    lab1 = await seedTenant(t.platformDb);
    lab2 = await seedTenant(t.platformDb);
  });
  afterAll(() => t.close());

  it('serves each lab its own profile on its own host', async () => {
    const r1 = await get(lab1.host).expect(200);
    const r2 = await get(`${lab2.host}:443`).expect(200);
    expect(r1.body.slug).toBe(lab1.slug);
    expect(r2.body.slug).toBe(lab2.slug);
  });

  it('ignores tenant hints in headers and query strings', async () => {
    const r = await get(lab1.host, `/api/v1/public/tenant?tenantId=${lab2.id}&tenant=${lab2.slug}`)
      .set('X-Tenant', lab2.slug)
      .set('X-Tenant-Id', lab2.id)
      .set('X-Forwarded-Host', lab2.host)
      .expect(200);
    expect(r.body.slug).toBe(lab1.slug);
  });

  it('answers 404 with no tenant information on an unknown host', async () => {
    const r = await get('nobody.lab.test').expect(404);
    expect(JSON.stringify(r.body)).not.toMatch(/lab\.test|slug/);
  });

  it('hides tenant routes on the platform and marketing hosts', async () => {
    await get('console.lab.test').expect(404);
    await get('lab.test').expect(404);
    await get('www.lab.test').expect(404);
  });

  it('does not resolve labs that are pending approval or rejected', async () => {
    const pending = await seedTenant(t.platformDb, { status: 'PENDING_APPROVAL' });
    const rejected = await seedTenant(t.platformDb, { status: 'REJECTED' });
    await get(pending.host).expect(404);
    await get(rejected.host).expect(404);
  });

  it('answers 423 for a suspended lab', async () => {
    const suspended = await seedTenant(t.platformDb, { status: 'SUSPENDED' });
    const r = await get(suspended.host).expect(423);
    expect(r.body.error.code).toBe('TENANT_SUSPENDED');
  });

  it('does not resolve a domain until it is verified', async () => {
    await t.platformDb.tenantDomain.create({
      data: { tenantId: lab1.id, hostname: 'results.clinic.example', type: 'CUSTOM', status: 'PENDING_VERIFICATION' },
    });
    await get('results.clinic.example').expect(404);
  });

  it('serves the health check on any host', async () => {
    await get('anything.example', '/health').expect(200);
  });
});
