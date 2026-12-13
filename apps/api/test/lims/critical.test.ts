import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CriticalEscalation } from '../../src/lims/critical-escalation.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';
import { outbox } from '../helpers/registration.js';

type Item = {
  id: string; flag: string; valueNumeric: string; criticalLow: string | null; criticalHigh: string | null; waitingMin: number; overdue: boolean;
  criticalNotifiedAt: string | null; criticalNotifiedTo: string | null; calls: { outcome: string; name: string }[];
  patient: { fullNameAr: string; phone: string | null }; order: { orderNo: string; referringDoctor: { fullNameAr: string; phone: string | null } | null };
};

describe('critical result alerts', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient;
  let tech: HostClient;
  let techB: HostClient;
  let reviewer: { c: HostClient; id: string };
  let glu: string;
  let patientId: string;
  let doctorId: string;
  const job = () => t.app.get(CriticalEscalation);

  /** an order for glucose with a referring doctor, labelled, collected and received; returns the glucose result id */
  const criticalGlucose = async (value = '30') => {
    const o = await s.owner.post('/api/v1/orders', { patientId, branchId: s.branchA, items: [{ testId: glu }], referringDoctorId: doctorId });
    const g = (await reception.post(`/api/v1/orders/${o.body.id}/specimens/generate`)).body;
    for (const sp of g.specimens) {
      await reception.post(`/api/v1/specimens/${sp.id}/collect`);
      await tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA });
    }
    const sh = (await tech.get(`/api/v1/orders/${o.body.id}/results`)).body;
    const r = sh.results[0];
    const put = await tech.put(`/api/v1/results/${r.id}`, { value, version: 0 });
    expect(put.status).toBe(200);
    return { id: r.id as string, orderId: o.body.id as string, orderNo: o.body.orderNo as string };
  };
  const open = async (c: HostClient = tech) => (await c.get('/api/v1/critical-results')).body.items as Item[];
  const call = (id: string, body: Record<string, unknown>, c: HostClient = tech) =>
    c.post(`/api/v1/results/${id}/critical-calls`, { recipient: 'DOCTOR', name: 'د. سامي عادل', method: 'PHONE', ...body });

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    tech = (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchA] })).c;
    techB = (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchB] })).c;
    reviewer = await staffWith(t, s, { roleKeys: ['AUTHORIZED_REVIEWER'], branchIds: [s.branchA] });
    await t.platformDb.user.update({ where: { id: reviewer.id }, data: { email: 'reviewer.critical@example.com' } });
    const serum = (await s.owner.post('/api/v1/catalog/specimen-types', { code: 'SERUM', nameAr: 'سيرم', nameEn: 'Serum' })).body.id;
    glu = (await s.owner.post('/api/v1/catalog/tests', { code: 'GLU', nameAr: 'سكر صائم', nameEn: 'Fasting glucose', turnaroundHours: 24, price: '50', specimenTypeId: serum, defaultUnit: 'mg/dL', decimals: 0 })).body.id;
    const range = (await s.owner.post(`/api/v1/catalog/tests/${glu}/ranges`, { unit: 'mg/dL', sex: null, ageMinDays: 0, low: '70', high: '100', criticalLow: '40', criticalHigh: '400' })).body.id;
    expect((await reviewer.c.post(`/api/v1/catalog/ranges/${range}/approve`)).status).toBe(200);
    patientId = (await s.owner.post('/api/v1/patients', { fullNameAr: 'نادية فهمي', sex: 'FEMALE', birthDate: '1960-01-01', phone: '01077700033' })).body.id;
    doctorId = (await s.owner.post('/api/v1/doctors', { fullNameAr: 'د. سامي عادل', specialty: 'باطنة', phone: '01011112299' })).body.id;
  });
  afterAll(() => t.close());

  let first: { id: string; orderId: string; orderNo: string };
  it('lists critical values waiting for a call, with who to call', async () => {
    first = await criticalGlucose('30');
    const items = await open();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: first.id, flag: 'CRITICAL_LOW', valueNumeric: '30', criticalLow: '40', criticalHigh: '400', overdue: false, calls: [], criticalNotifiedAt: null,
      patient: { fullNameAr: 'نادية فهمي', phone: '+201077700033' },
      order: { orderNo: first.orderNo, referringDoctor: { fullNameAr: 'سامي عادل', phone: '+201011112299' } },
    });
    expect((await tech.get('/api/v1/critical-results/summary')).body).toEqual({ open: 1, overdue: 0, escalateAfterMinutes: 30 });
    // another branch, another lab, and someone without results do not see it
    expect(await open(techB)).toHaveLength(0);
    expect(await open(other.owner)).toHaveLength(0);
    expect((await reception.get('/api/v1/critical-results')).status).toBe(403);
    expect((await techB.get(`/api/v1/critical-results?branchId=${s.branchA}`)).body.error.code).toBe('OUT_OF_SCOPE');
    // one value, for the call form on the results sheet: same shape, same walls
    expect((await tech.get(`/api/v1/results/${first.id}/critical`)).body).toMatchObject({ id: first.id, patient: { phone: '+201077700033' } });
    expect((await techB.get(`/api/v1/results/${first.id}/critical`)).status).toBe(404);
    expect((await other.owner.get(`/api/v1/results/${first.id}/critical`)).status).toBe(404);
    expect((await reception.get(`/api/v1/results/${first.id}/critical`)).status).toBe(403);
  });

  it('logs missed calls, and counts the value as told only when someone repeated it back', async () => {
    const missed = await call(first.id, { outcome: 'NO_ANSWER', note: 'العيادة مقفولة' });
    expect(missed.status).toBe(200);
    expect(missed.body).toMatchObject({ criticalNotifiedAt: null, calls: [{ outcome: 'NO_ANSWER', name: 'د. سامي عادل' }] });
    expect((await reviewer.c.post(`/api/v1/results/${first.id}/approve`, { decision: 'APPROVED' })).body.error.code).toBe('CRITICAL_NOT_NOTIFIED');
    // reached, but the value was not read back
    const noRead = await call(first.id, { outcome: 'REACHED', readBack: false });
    expect(noRead.status).toBe(400);
    expect((await call(first.id, { outcome: 'REACHED', readBack: true }, reception)).status).toBe(403);
    expect((await call(first.id, { outcome: 'REACHED', readBack: true }, techB)).status).toBe(404);
    const told = await call(first.id, { recipient: 'PATIENT', name: 'نادية فهمي', outcome: 'REACHED', readBack: true });
    expect(told.body).toMatchObject({ criticalNotifiedTo: 'المريض: نادية فهمي', criticalNotifiedAt: expect.any(String), overdue: false });
    expect(told.body.calls.map((c: { outcome: string }) => c.outcome)).toEqual(['NO_ANSWER', 'REACHED']);
    // a later call to the doctor is logged too, without changing who was told first
    expect((await call(first.id, { outcome: 'REACHED', readBack: true })).body.criticalNotifiedTo).toBe('المريض: نادية فهمي');
    expect(await open()).toHaveLength(0);
    const done = (await tech.get('/api/v1/critical-results?state=done')).body.items as Item[];
    expect(done.map((d) => d.id)).toEqual([first.id]);
    expect(done[0]!.calls).toHaveLength(3);
    const log = await t.platformDb.auditLog.findMany({ where: { tenantId: s.lab.id, entityId: first.id, action: { startsWith: 'result.critical' } }, orderBy: { at: 'asc' } });
    expect(log.map((l) => l.action)).toEqual(['result.critical_call', 'result.critical_notified', 'result.critical_call']);
    expect((await reviewer.c.post(`/api/v1/results/${first.id}/approve`, { decision: 'APPROVED' })).status).toBe(200);
  });

  it('a corrected value is a new critical value: it waits for a new call', async () => {
    const r = await criticalGlucose('35');
    await call(r.id, { outcome: 'REACHED', readBack: true });
    expect(await open()).toHaveLength(0);
    const fixed = await tech.put(`/api/v1/results/${r.id}`, { value: '20', version: 1 });
    expect(fixed.status).toBe(200);
    const again = (await open()).find((i) => i.id === r.id)!;
    expect(again).toMatchObject({ valueNumeric: '20', criticalNotifiedAt: null, calls: [] });
    await call(r.id, { outcome: 'REACHED', readBack: true });
  });

  it('lets the lab set the reminder; only managers change it', async () => {
    expect((await tech.get('/api/v1/lab/critical-settings')).body).toEqual({ escalateAfterMinutes: 30, emailManagers: true });
    expect((await tech.put('/api/v1/lab/critical-settings', { escalateAfterMinutes: 10, emailManagers: true })).status).toBe(403);
    expect((await s.owner.put('/api/v1/lab/critical-settings', { escalateAfterMinutes: 3, emailManagers: true })).status).toBe(400);
    expect((await s.owner.put('/api/v1/lab/critical-settings', { escalateAfterMinutes: 10, emailManagers: true })).body).toEqual({ escalateAfterMinutes: 10, emailManagers: true });
  });

  it('emails the managers once when a value waits too long, with nothing medical in it', async () => {
    const r = await criticalGlucose('25');
    const mails = () => outbox(t).filter((m) => /نتيجة حرجة مستنية تبليغ/.test(m.subject));
    const before = mails().length;
    // not yet due
    expect((await job().run()).find((x) => x.tenantId === s.lab.id)).toBeUndefined();
    await t.platformDb.result.update({ where: { id: r.id }, data: { enteredAt: new Date(Date.now() - 12 * 60_000) } });
    expect((await tech.get('/api/v1/critical-results/summary')).body).toMatchObject({ open: 1, overdue: 1 });
    expect((await open())[0]).toMatchObject({ overdue: true });
    const ran = (await job().run()).find((x) => x.tenantId === s.lab.id);
    expect(ran).toMatchObject({ results: 1 });
    const sent = mails().slice(before);
    const owner = await t.platformDb.user.findFirstOrThrow({ where: { tenantId: s.lab.id, isOwner: true }, select: { email: true } });
    expect(sent.map((m) => m.to).sort()).toEqual([owner.email, 'reviewer.critical@example.com'].sort());
    expect(ran!.recipients).toBe(2);
    for (const m of sent) {
      expect(m.text).toMatch(/عدّى عليها أكتر من 10 دقيقة/);
      expect(m.text).toMatch(new RegExp(`/critical$`, 'm'));
      expect(m.text).not.toMatch(/نادية|سكر|GLU|25|mg/);
    }
    // once only
    expect((await job().run()).find((x) => x.tenantId === s.lab.id)).toBeUndefined();
    expect(mails().length).toBe(before + 2);
    const log = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'result.critical_escalated' } });
    expect(log?.metadata).toMatchObject({ results: 1, recipients: 2, afterMinutes: 10 });
    await call(r.id, { outcome: 'REACHED', readBack: true });
  });

  it('sends no email when the lab turned it off', async () => {
    await s.owner.put('/api/v1/lab/critical-settings', { escalateAfterMinutes: 10, emailManagers: false });
    const r = await criticalGlucose('500');
    await t.platformDb.result.update({ where: { id: r.id }, data: { enteredAt: new Date(Date.now() - 60 * 60_000) } });
    const before = outbox(t).length;
    expect((await job().run()).find((x) => x.tenantId === s.lab.id)).toBeUndefined();
    expect(outbox(t).length).toBe(before);
    expect((await open())[0]).toMatchObject({ id: r.id, flag: 'CRITICAL_HIGH', overdue: true });
  });
});
