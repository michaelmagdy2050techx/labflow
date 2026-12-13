import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';
import { outbox } from '../helpers/registration.js';

type Point = { resultId?: string; orderId: string; orderNo: string; at: string; value: string; numeric: boolean; unit: string | null; flag: string | null; refLow: string | null; refHigh: string | null; refText: string | null };
type Series = { test: { id: string; code: string; nameAr: string }; unit: string | null; numeric: boolean; points: Point[] };
type SheetResult = { id: string; currentVersion: number; test: { id: string }; previous: Point | null; previousElsewhere: boolean };

const codeIn = (text: string) => /\b(\d{6})\b/.exec(text)?.[1] ?? null;

describe('result trends and the previous value', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient;
  let techA: HostClient;
  let reviewerA: HostClient;
  let staffB: { reception: HostClient; tech: HostClient; reviewer: HostClient };
  let glu: string;
  let hcv: string;
  let negative: string;
  let phone = 0;

  const newPatient = async (email?: string) =>
    (await s.owner.post('/api/v1/patients', {
      fullNameAr: 'هالة سامي رشدي', sex: 'FEMALE', birthDate: '1979-09-02', phone: `0109${String(Date.now() + phone++).slice(-7)}`, ...(email ? { email } : {}),
    })).body.id as string;

  /** An order taken through the bench: values entered and approved, released unless asked not to. */
  const order = async (patientId: string, values: [testId: string, value: { value?: string; optionId?: string }][], o: { branch?: 'A' | 'B'; release?: boolean } = {}) => {
    const b = o.branch ?? 'A';
    const crew = b === 'A' ? { reception, tech: techA, reviewer: reviewerA } : staffB;
    const branchId = b === 'A' ? s.branchA : s.branchB;
    const id = (await s.owner.post('/api/v1/orders', { patientId, branchId, items: values.map(([testId]) => ({ testId })) })).body.id as string;
    const specimens = (await crew.reception.post(`/api/v1/orders/${id}/specimens/generate`)).body.specimens as { id: string; barcode: string }[];
    for (const sp of specimens) {
      expect((await crew.reception.post(`/api/v1/specimens/${sp.id}/collect`)).status).toBe(200);
      expect((await crew.tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId })).status).toBe(200);
    }
    const rows = (await crew.tech.get(`/api/v1/orders/${id}/results`)).body.results as SheetResult[];
    for (const [testId, v] of values) {
      const r = rows.find((x) => x.test.id === testId)!;
      expect((await crew.tech.put(`/api/v1/results/${r.id}`, { ...v, version: 0 })).status).toBe(200);
      expect((await crew.reviewer.post(`/api/v1/results/${r.id}/approve`, { decision: 'APPROVED' })).status).toBe(200);
    }
    if (o.release !== false) expect((await crew.reviewer.post(`/api/v1/orders/${id}/release`, { allowUnpaid: true, notifyPatient: false })).status).toBe(200);
    return id;
  };
  const sheet = async (c: HostClient, orderId: string, testId: string) =>
    ((await c.get(`/api/v1/orders/${orderId}/results`)).body.results as SheetResult[]).find((r) => r.test.id === testId)!;
  const trends = async (c: HostClient, patientId: string, q = '') => (await c.get(`/api/v1/patients/${patientId}/trends${q}`)).body as { series: Series[] };

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    await t.platformDb.tenantEntitlementOverride.create({ data: { tenantId: s.lab.id, featureKey: 'module.online_booking', enabled: true, reason: 'test' } });
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    techA = (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchA] })).c;
    reviewerA = (await staffWith(t, s, { roleKeys: ['AUTHORIZED_REVIEWER'], branchIds: [s.branchA] })).c;
    staffB = {
      reception: (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchB] })).c,
      tech: (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchB] })).c,
      reviewer: (await staffWith(t, s, { roleKeys: ['AUTHORIZED_REVIEWER'], branchIds: [s.branchB] })).c,
    };
    const serum = (await s.owner.post('/api/v1/catalog/specimen-types', { code: 'SERUM', nameAr: 'سيرم', nameEn: 'Serum' })).body.id;
    glu = (await s.owner.post('/api/v1/catalog/tests', { code: 'GLU', nameAr: 'سكر صائم', nameEn: 'Fasting glucose', turnaroundHours: 24, price: '50', specimenTypeId: serum, defaultUnit: 'mg/dL', decimals: 0 })).body.id;
    const range = await s.owner.post(`/api/v1/catalog/tests/${glu}/ranges`, { unit: 'mg/dL', low: '70', high: '100' });
    expect((await reviewerA.post(`/api/v1/catalog/ranges/${range.body.id}/approve`)).status).toBe(200);
    hcv = (await s.owner.post('/api/v1/catalog/tests', { code: 'HCV', nameAr: 'فيروس سي', nameEn: 'HCV antibody', turnaroundHours: 24, price: '120', specimenTypeId: serum, resultType: 'OPTION' })).body.id;
    const opts = await s.owner.put(`/api/v1/catalog/tests/${hcv}/options`, [{ valueAr: 'سلبي', valueEn: 'Negative', isAbnormal: false }, { valueAr: 'إيجابي', valueEn: 'Positive', isAbnormal: true }]);
    expect(opts.status).toBe(200);
    negative = opts.body.find((x: { valueEn: string }) => x.valueEn === 'Negative').id;
  });
  afterAll(() => t.close());

  it('shows the value the patient was last given for the same test, and only given values', async () => {
    const p = await newPatient();
    const first = await order(p, [[glu, { value: '95' }]]);
    const second = await order(p, [[glu, { value: '130' }]], { release: false });

    expect((await sheet(techA, first, glu)).previous).toBeNull();
    const prev = (await sheet(techA, second, glu)).previous!;
    expect(prev).toMatchObject({ orderId: first, value: '95', unit: 'mg/dL', flag: 'NORMAL', refLow: '70', refHigh: '100' });
    expect(new Date(prev.at).getTime()).toBeLessThanOrEqual(Date.now());

    // a value still waiting for release is not "previous" for a later order; once released it is
    const third = await order(p, [[glu, { value: '128' }]], { release: false });
    expect((await sheet(techA, third, glu)).previous).toMatchObject({ orderId: first, value: '95' });
    expect((await reviewerA.post(`/api/v1/orders/${second}/release`, { allowUnpaid: true, notifyPatient: false })).status).toBe(200);
    expect((await sheet(techA, third, glu)).previous).toMatchObject({ orderId: second, value: '130', flag: 'HIGH' });

    // an amendment after release: the corrected value is the one the patient now has
    const r = await sheet(reviewerA, first, glu);
    expect((await reviewerA.post(`/api/v1/results/${r.id}/amend`, { value: '97', version: r.currentVersion, reason: 'خطأ في النقل', notifyPatient: false })).status).toBe(200);
    expect((await sheet(techA, second, glu)).previous).toMatchObject({ orderId: first, value: '97' });
  });

  it('draws each test over time from released values, oldest first, one series per unit', async () => {
    const p = await newPatient();
    const o1 = await order(p, [[glu, { value: '88' }], [hcv, { optionId: negative }]]);
    const o2 = await order(p, [[glu, { value: '104' }]]);
    await order(p, [[glu, { value: '99' }]], { release: false });

    const all = await trends(techA, p);
    const g = all.series.find((x) => x.test.id === glu)!;
    expect(g).toMatchObject({ test: { code: 'GLU', nameAr: 'سكر صائم' }, unit: 'mg/dL', numeric: true });
    expect(g.points.map((x) => [x.orderId, x.value, x.flag])).toEqual([[o1, '88', 'NORMAL'], [o2, '104', 'HIGH']]);
    expect(g.points[0]).toMatchObject({ numeric: true, refLow: '70', refHigh: '100', resultId: expect.any(String) });
    expect(all.series.find((x) => x.test.id === hcv)).toMatchObject({ numeric: false, points: [{ value: 'سلبي', numeric: false }] });
    // the series with the latest value comes first
    expect(all.series[0]!.test.id).toBe(glu);

    const only = await trends(techA, p, `?testId=${hcv}`);
    expect(only.series.map((x) => x.test.id)).toEqual([hcv]);

    // a unit change starts a new series instead of mixing numbers that do not compare
    const [old] = await t.platformDb.result.findMany({ where: { tenantId: s.lab.id, orderId: o1, testId: glu } });
    await t.platformDb.result.update({ where: { id: old!.id }, data: { unit: 'mmol/L' } });
    const split = (await trends(techA, p)).series.filter((x) => x.test.id === glu);
    expect(split.map((x) => [x.unit, x.points.length])).toEqual([['mg/dL', 1], ['mmol/L', 1]]);

    const audit = await t.platformDb.auditLog.findMany({ where: { tenantId: s.lab.id, action: 'patient.trends_view', entityId: p }, orderBy: { at: 'asc' } });
    expect(audit.length).toBeGreaterThanOrEqual(3);
    expect(audit[0]).toMatchObject({ actorType: 'STAFF', metadata: { testId: null } });
  });

  it('keeps to the branches a reader may open, and needs results access', async () => {
    const p = await newPatient();
    const inB = await order(p, [[glu, { value: '91' }]], { branch: 'B' });
    const inA = await order(p, [[glu, { value: '93' }]], { release: false });

    // branch A staff see that an earlier value exists in another branch, not what it was
    const a = await sheet(techA, inA, glu);
    expect(a).toMatchObject({ previous: null, previousElsewhere: true });
    expect((await sheet(s.owner, inA, glu)).previous).toMatchObject({ orderId: inB, value: '91' });
    expect((await sheet(s.owner, inA, glu)).previousElsewhere).toBe(false);

    expect((await trends(techA, p)).series).toEqual([]);
    expect((await trends(staffB.tech, p)).series.find((x) => x.test.id === glu)!.points.map((x) => x.value)).toEqual(['91']);
    expect((await trends(s.owner, p)).series[0]!.points.map((x) => x.value)).toEqual(['91']);

    const denied = await reception.get(`/api/v1/patients/${p}/trends`);
    expect(denied.status).toBe(403);
    expect((await other.owner.get(`/api/v1/patients/${p}/trends`)).status).toBe(404);
    expect((await s.owner.get(`/api/v1/patients/${p}/trends?testId=nope`)).status).toBe(400);
  });

  it('gives the portal the same released values for the people on the account, nothing about staff', async () => {
    const email = 'trend.portal@example.com';
    const p = await newPatient(email);
    const stranger = await newPatient();
    await order(p, [[glu, { value: '86' }]]);
    await order(p, [[glu, { value: '112' }]]);
    await order(p, [[glu, { value: '140' }]], { release: false });
    await order(stranger, [[glu, { value: '77' }]]);

    const c = new HostClient(t.app, s.lab.host);
    await t.redis.del(...(await t.redis.keys('rl:portal-*-ip:*')), `rl:portal-code:${s.lab.id}:${email}`);
    const code = await c.post('/api/v1/portal/auth/code', { email });
    const mail = outbox(t).filter((m) => m.to === email).at(-1)!;
    expect((await c.post('/api/v1/portal/auth/verify', { email, verificationId: code.body.verificationId, code: codeIn(mail.text) })).status).toBe(200);

    // not on the account until the lab confirms the record is theirs
    expect((await c.get(`/api/v1/portal/trends/${p}`)).status).toBe(404);
    const [req] = (await s.owner.get('/api/v1/portal-links?status=PENDING')).body.items.filter((x: { patient: { id: string } }) => x.patient.id === p);
    expect((await s.owner.post(`/api/v1/portal-links/${req.id}/approve`, { relation: 'SELF' })).status).toBe(200);

    const mine = await c.get(`/api/v1/portal/trends/${p}`);
    expect(mine.status).toBe(200);
    const g = (mine.body.series as Series[]).find((x) => x.test.id === glu)!;
    expect(g.points.map((x) => [x.value, x.flag])).toEqual([['86', 'NORMAL'], ['112', 'HIGH']]);
    expect(g.points[0]).not.toHaveProperty('resultId');
    expect(JSON.stringify(mine.body)).not.toMatch(/enteredBy|approv|fullNameAr/);

    expect((await c.get(`/api/v1/portal/trends/${stranger}`)).status).toBe(404);
    expect((await new HostClient(t.app, s.lab.host).get(`/api/v1/portal/trends/${p}`)).status).toBe(401);
    const seen = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'patient.trends_view', entityId: p, actorType: 'PATIENT' } });
    expect(seen).toMatchObject({ metadata: { via: 'portal' } });
  });
});
