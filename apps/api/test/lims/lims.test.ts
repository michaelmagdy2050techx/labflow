import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

type Sheet = { order: { status: string }; reports: { version: number; status: string }[]; results: R[] };
type R = { id: string; status: string; value: string | null; flag: string | null; isCritical: boolean; refText: string | null; currentVersion: number; returned: unknown; test: { code: string } };

describe('specimens and results', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient; // branch A: labels and collection
  let tech: HostClient; // branch A: receives, rejects, enters results
  let techB: HostClient; // branch B only
  let supervisor: HostClient; // technical review
  let reviewer: HostClient; // authorized approval (two-step done)
  let patientId: string;
  const ids: Record<string, string> = {};

  const newOrder = async (testCodes: string[]) => {
    const r = await s.owner.post('/api/v1/orders', { patientId, branchId: s.branchA, items: testCodes.map((c) => ({ testId: ids[c] })) });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    return r.body.id as string;
  };
  const sheet = async (orderId: string, c: HostClient = tech) => (await c.get(`/api/v1/orders/${orderId}/results`)).body as Sheet;
  const result = (sh: Sheet, code: string) => sh.results.find((r) => r.test.code === code)!;
  /** labels, collects and receives every tube of an order */
  const toBench = async (orderId: string) => {
    const g = (await reception.post(`/api/v1/orders/${orderId}/specimens/generate`)).body;
    for (const sp of g.specimens) {
      await reception.post(`/api/v1/specimens/${sp.id}/collect`);
      await tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA });
    }
    return g.specimens as { id: string; barcode: string }[];
  };

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    tech = (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchA] })).c;
    techB = (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchB] })).c;
    supervisor = (await staffWith(t, s, { roleKeys: ['SUPERVISOR'], branchIds: [s.branchA] })).c;
    reviewer = (await staffWith(t, s, { roleKeys: ['AUTHORIZED_REVIEWER'], branchIds: [s.branchA] })).c;

    const serum = (await s.owner.post('/api/v1/catalog/specimen-types', { code: 'SERUM', nameAr: 'سيرم', nameEn: 'Serum' })).body.id;
    const urine = (await s.owner.post('/api/v1/catalog/specimen-types', { code: 'URINE', nameAr: 'بول', nameEn: 'Urine' })).body.id;
    const gel = (await s.owner.post('/api/v1/catalog/container-types', { code: 'SST', nameAr: 'جل', nameEn: 'Gel', capColor: 'gold' })).body.id;
    const mk = async (code: string, extra: Record<string, unknown>) => {
      const r = await s.owner.post('/api/v1/catalog/tests', { code, nameAr: `تحليل ${code}`, nameEn: `Test ${code}`, turnaroundHours: 24, price: '50', ...extra });
      if (r.status !== 201) throw new Error(JSON.stringify(r.body));
      ids[code] = r.body.id;
    };
    await mk('GLU', { specimenTypeId: serum, containerTypeId: gel, defaultUnit: 'mg/dL', decimals: 0 });
    await mk('TCHOL', { specimenTypeId: serum, containerTypeId: gel, defaultUnit: 'mg/dL', decimals: 0 });
    await mk('HDL', { specimenTypeId: serum, containerTypeId: gel, defaultUnit: 'mg/dL', decimals: 0 });
    await mk('NONHDL', { resultType: 'CALCULATED', calculationFormula: '{TCHOL} - {HDL}', defaultUnit: 'mg/dL', decimals: 0 });
    await mk('UPREG', { specimenTypeId: urine, resultType: 'OPTION' });
    await mk('NOTYPE', {});
    await s.owner.put(`/api/v1/catalog/tests/${ids.UPREG}/options`, [
      { valueAr: 'سلبي', valueEn: 'Negative', isAbnormal: false },
      { valueAr: 'إيجابي', valueEn: 'Positive', isAbnormal: true },
    ]);
    // glucose: an approved range for women, a different (draft, so unused) one for both sexes
    const female = (await s.owner.post(`/api/v1/catalog/tests/${ids.GLU}/ranges`, { unit: 'mg/dL', sex: 'FEMALE', ageMinDays: 6570, low: '70', high: '100', criticalLow: '40', criticalHigh: '400' })).body.id;
    expect((await reviewer.post(`/api/v1/catalog/ranges/${female}/approve`)).status).toBe(200);
    await s.owner.post(`/api/v1/catalog/tests/${ids.GLU}/ranges`, { unit: 'mg/dL', sex: null, ageMinDays: 0, low: '1', high: '2' });
    patientId = (await s.owner.post('/api/v1/patients', { fullNameAr: 'مريضة المعمل', sex: 'FEMALE', birthDate: '1985-05-01', phone: '01077700011' })).body.id;
  });
  afterAll(() => t.close());

  it('groups tests into tubes by specimen type and container, once', async () => {
    const bad = await newOrder(['GLU', 'NOTYPE']);
    const missing = await reception.post(`/api/v1/orders/${bad}/specimens/generate`);
    expect(missing.body.error).toMatchObject({ code: 'SPECIMEN_TYPE_MISSING', details: { tests: [ids.NOTYPE] } });

    const o = await newOrder(['GLU', 'TCHOL', 'HDL', 'NONHDL', 'UPREG']);
    const g = await reception.post(`/api/v1/orders/${o}/specimens/generate`);
    expect(g.status).toBe(200);
    expect(g.body.specimens).toHaveLength(2); // one gel tube for three serum tests, one urine cup; none for the calculated test
    const gelTube = g.body.specimens.find((x: { specimenType: { code: string } }) => x.specimenType.code === 'SERUM');
    expect(gelTube.tests.map((x: { code: string }) => x.code).sort()).toEqual(['GLU', 'HDL', 'TCHOL']);
    expect(gelTube.barcode).toMatch(/^\d{10}$/);
    expect(g.body.ungrouped).toEqual([]);
    const again = await reception.post(`/api/v1/orders/${o}/specimens/generate`);
    expect(again.body.specimens.map((x: { barcode: string }) => x.barcode)).toEqual(g.body.specimens.map((x: { barcode: string }) => x.barcode));
    expect((await s.owner.get(`/api/v1/orders/${o}`)).body.status).toBe('AWAITING_COLLECTION');
    expect((await sheet(o, s.owner)).results).toHaveLength(5);
  });

  it('collects, then receives by barcode at the lab, with every step recorded', async () => {
    const o = await newOrder(['GLU']);
    const [sp] = (await reception.post(`/api/v1/orders/${o}/specimens/generate`)).body.specimens;
    expect((await tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA })).body.error.code).toBe('NOT_COLLECTED');
    const c = await reception.post(`/api/v1/specimens/${sp.id}/collect`);
    expect(c.body.specimens[0]).toMatchObject({ status: 'COLLECTED' });
    expect((await reception.post(`/api/v1/specimens/${sp.id}/collect`)).body.error.code).toBe('SPECIMEN_STATE');
    expect((await s.owner.get(`/api/v1/orders/${o}`)).body.status).toBe('COLLECTED');
    // a technician of another branch may not receive into branch A
    expect((await techB.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA })).body.error.code).toBe('OUT_OF_SCOPE');
    const r = await tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA });
    expect(r.body).toMatchObject({ status: 'RECEIVED', barcode: sp.barcode });
    expect((await tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA })).body.error.code).toBe('ALREADY_RECEIVED');
    expect((await s.owner.get(`/api/v1/orders/${o}`)).body.status).toBe('IN_PROGRESS');
    const events = (await tech.get(`/api/v1/orders/${o}/specimens`)).body.specimens[0].events.map((e: { type: string }) => e.type);
    expect(events).toEqual(['LABEL_PRINTED', 'COLLECTED', 'RECEIVED']);
    // another lab's scanner knows nothing about this barcode
    expect((await other.owner.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: other.branchA })).body.error.code).toBe('SPECIMEN_NOT_FOUND');
    expect((await other.owner.get(`/api/v1/orders/${o}/specimens`)).status).toBe(404);
  });

  it('rejects a tube with the lab reason and moves its tests to a new tube', async () => {
    const reasons = (await s.owner.post('/api/v1/catalog/rejection-reasons/standard')).body;
    expect(reasons.length).toBeGreaterThanOrEqual(5);
    const hemolyzed = reasons.find((x: { code: string }) => x.code === 'HEMOLYZED').id;
    const o = await newOrder(['GLU']);
    const sp = (await toBench(o))[0]!;
    const typed = await tech.put(`/api/v1/results/${result(await sheet(o), 'GLU').id}`, { value: '90', version: 0 });
    expect(typed.status).toBe(200);
    const rej = await tech.post(`/api/v1/specimens/${sp.id}/reject`, { reasonId: hemolyzed, note: 'لون أحمر' });
    expect(rej.status).toBe(200);
    const [old, fresh] = rej.body.specimens;
    expect(old).toMatchObject({ status: 'REJECTED', tests: [] });
    expect(fresh).toMatchObject({ status: 'PENDING_COLLECTION', recollectionOfId: sp.id, tests: [{ code: 'GLU' }] });
    expect(fresh.barcode).not.toBe(sp.barcode);
    expect(result(await sheet(o), 'GLU')).toMatchObject({ status: 'PENDING', value: null });
    expect((await s.owner.get(`/api/v1/orders/${o}`)).body.status).toBe('AWAITING_COLLECTION');
    expect((await tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA })).body.error.code).toBe('SPECIMEN_REJECTED');
  });

  it('flags from the approved range for the patient and records each version', async () => {
    const o = await newOrder(['GLU', 'TCHOL', 'HDL', 'NONHDL', 'UPREG']);
    await toBench(o);
    let sh = await sheet(o);
    expect(result(sh, 'GLU').refText).toBe('70 - 100'); // the women's range, not the draft one
    const glu = result(sh, 'GLU');
    expect((await tech.put(`/api/v1/results/${glu.id}`, { value: '95.5', version: 0 })).body.error.code).toBe('VALUE_INVALID'); // no decimals for this test
    sh = (await tech.put(`/api/v1/results/${glu.id}`, { value: '120', version: 0 })).body;
    expect(result(sh, 'GLU')).toMatchObject({ status: 'ENTERED', value: '120', flag: 'HIGH', isCritical: false, currentVersion: 1 });
    expect((await tech.put(`/api/v1/results/${glu.id}`, { value: '125', version: 0 })).body.error.code).toBe('VERSION_CONFLICT');
    sh = (await tech.put(`/api/v1/results/${glu.id}`, { value: '450', version: 1 })).body;
    expect(result(sh, 'GLU')).toMatchObject({ flag: 'CRITICAL_HIGH', isCritical: true });
    // no range for cholesterol: no flag is invented
    sh = (await tech.put(`/api/v1/results/${result(sh, 'TCHOL').id}`, { value: '210', version: 0 })).body;
    expect(result(sh, 'TCHOL').flag).toBeNull();
    expect(result(sh, 'NONHDL').status).toBe('PENDING');
    sh = (await tech.put(`/api/v1/results/${result(sh, 'HDL').id}`, { value: '50', version: 0 })).body;
    expect(result(sh, 'NONHDL')).toMatchObject({ status: 'ENTERED', value: '160' });
    expect((await tech.put(`/api/v1/results/${result(sh, 'NONHDL').id}`, { value: '1', version: 1 })).body.error.code).toBe('RESULT_CALCULATED');
    const positive = (await s.owner.get(`/api/v1/catalog/tests/${ids.UPREG}`)).body.options.find((x: { valueEn: string }) => x.valueEn === 'Positive').id;
    sh = (await tech.put(`/api/v1/results/${result(sh, 'UPREG').id}`, { optionId: positive, version: 0 })).body;
    expect(result(sh, 'UPREG')).toMatchObject({ value: 'إيجابي', flag: 'ABNORMAL' });
    const h = (await tech.get(`/api/v1/results/${glu.id}/history`)).body;
    expect(h.versions.map((v: { valueNumeric: string }) => v.valueNumeric)).toEqual(['450', '120']);
    // results of branch A are not someone else's work
    expect((await techB.put(`/api/v1/results/${glu.id}`, { value: '90', version: 2 })).status).toBe(404);
    expect((await reception.get(`/api/v1/orders/${o}/results`)).status).toBe(403);
  });

  it('needs a second person to review and approve, and a call log for critical values', async () => {
    const o = await newOrder(['GLU', 'TCHOL']);
    await toBench(o);
    let sh = await sheet(o);
    sh = (await tech.put(`/api/v1/results/${result(sh, 'GLU').id}`, { value: '30', version: 0 })).body;
    sh = (await tech.put(`/api/v1/results/${result(sh, 'TCHOL').id}`, { value: '180', version: 0 })).body;
    const glu = result(sh, 'GLU').id;
    const chol = result(sh, 'TCHOL').id;
    expect((await tech.post(`/api/v1/results/${glu}/review`, { decision: 'APPROVED' })).status).toBe(403); // no review permission
    const back = await supervisor.post(`/api/v1/results/${chol}/review`, { decision: 'RETURNED', comment: 'راجع المعايرة' });
    expect(result(back.body, 'TCHOL')).toMatchObject({ status: 'ENTERED', returned: { comment: 'راجع المعايرة' } });
    expect((await supervisor.post(`/api/v1/results/${chol}/review`, { decision: 'RETURNED' })).body.error.code).toBe('VALIDATION_ERROR');
    sh = (await supervisor.post(`/api/v1/results/${glu}/review`, { decision: 'APPROVED' })).body;
    expect(result(sh, 'GLU').status).toBe('TECHNICALLY_REVIEWED');
    expect((await reviewer.post(`/api/v1/results/${glu}/approve`, { decision: 'APPROVED' })).body.error.code).toBe('CRITICAL_NOT_NOTIFIED');
    await tech.post(`/api/v1/results/${glu}/critical-calls`, { recipient: 'DOCTOR', name: 'د. أحمد', method: 'PHONE', outcome: 'REACHED', readBack: true });
    sh = (await reviewer.post(`/api/v1/results/${glu}/approve`, { decision: 'APPROVED' })).body;
    expect(result(sh, 'GLU').status).toBe('APPROVED');
    expect((await tech.put(`/api/v1/results/${glu}`, { value: '31', version: 1 })).body.error.code).toBe('RESULT_LOCKED');
    // whoever entered a value may not approve it
    const self = await staffWith(t, s, { permissions: ['results.read', 'results.enter', 'results.approve'], branchIds: [s.branchA] });
    const own = (await self.c.put(`/api/v1/results/${chol}`, { value: '181', version: 1 })).body;
    expect((await self.c.post(`/api/v1/results/${chol}/approve`, { decision: 'APPROVED' })).body.error.code).toBe('SAME_PERSON');
    expect(result(own, 'TCHOL').currentVersion).toBe(2);
  });

  it('releases approved results into a report version, and amends with a new version', async () => {
    const o = await newOrder(['TCHOL', 'HDL', 'NONHDL']);
    await toBench(o);
    let sh = await sheet(o);
    sh = (await tech.put(`/api/v1/results/${result(sh, 'TCHOL').id}`, { value: '200', version: 0 })).body;
    sh = (await tech.put(`/api/v1/results/${result(sh, 'HDL').id}`, { value: '40', version: 0 })).body;
    for (const r of sh.results) sh = (await reviewer.post(`/api/v1/results/${r.id}/approve`, { decision: 'APPROVED' })).body;
    expect(sh.results.every((r) => r.status === 'APPROVED')).toBe(true);
    expect((await s.owner.get(`/api/v1/orders/${o}/report`)).body.error.code).toBe('REPORT_NONE');
    const unpaid = await reviewer.post(`/api/v1/orders/${o}/release`, {});
    expect(unpaid.body.error).toMatchObject({ code: 'BALANCE_DUE', details: { balanceDue: '150.00' } });
    sh = (await reviewer.post(`/api/v1/orders/${o}/release`, { allowUnpaid: true })).body;
    expect(sh.order.status).toBe('RELEASED');
    expect(sh.reports).toMatchObject([{ version: 1, status: 'FINAL' }]);
    expect((await reviewer.post(`/api/v1/orders/${o}/release`, { allowUnpaid: true })).body.error.code).toBe('NOTHING_TO_RELEASE');
    const rep = (await reception.get(`/api/v1/orders/${o}/report`)).body;
    expect(rep.results.map((r: { test: { code: string }; value: string }) => [r.test.code, r.value])).toEqual([
      ['HDL', '40'],
      ['NONHDL', '160'],
      ['TCHOL', '200'],
    ]);
    expect(rep.report.verificationCode).toMatch(/^[A-Z0-9]{10}$/);

    const hdl = result(sh, 'HDL');
    expect((await tech.post(`/api/v1/results/${hdl.id}/amend`, { value: '45', version: hdl.currentVersion, reason: 'خطأ في الإدخال' })).status).toBe(403);
    sh = (await reviewer.post(`/api/v1/results/${hdl.id}/amend`, { value: '45', version: hdl.currentVersion, reason: 'خطأ في الإدخال' })).body;
    expect(result(sh, 'HDL')).toMatchObject({ status: 'AMENDED', value: '45' });
    expect(result(sh, 'NONHDL')).toMatchObject({ status: 'AMENDED', value: '155' }); // follows its inputs
    expect(sh.reports.map((r) => [r.version, r.status])).toEqual([
      [2, 'AMENDED'],
      [1, 'FINAL'],
    ]);
    const after = (await reception.get(`/api/v1/orders/${o}/report`)).body;
    expect(after.report).toMatchObject({ version: 2, amendmentReason: 'خطأ في الإدخال' });
    expect((await other.owner.get(`/api/v1/orders/${o}/report`)).status).toBe(404);
  });

  it('keeps the worklist to the branch that received the specimens', async () => {
    const list = (await tech.get('/api/v1/lab/worklist?stage=entry')).body;
    expect(list.items.length).toBeGreaterThan(0);
    expect((await techB.get('/api/v1/lab/worklist?stage=entry')).body.items).toEqual([]);
    expect((await techB.get(`/api/v1/lab/worklist?branchId=${s.branchA}`)).body.error.code).toBe('OUT_OF_SCOPE');
    const toRelease = (await reviewer.get('/api/v1/lab/worklist?stage=release')).body.items;
    expect(toRelease.every((x: { counts: { APPROVED: number } }) => x.counts.APPROVED > 0)).toBe(true);
  });
});
