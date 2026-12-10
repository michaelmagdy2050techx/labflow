import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

describe('patients', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient;

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'] })).c;
  });
  afterAll(() => t.close());

  it('gives each new patient the next number of the lab, also under parallel registrations', async () => {
    const first = await reception.post('/api/v1/patients', { fullNameAr: 'أحمد محمود علي', phone: '01011112222', sex: 'MALE', birthDate: '1990-05-01' });
    expect(first.status).toBe(201);
    expect(first.body.patientNo).toBe('P-000001');
    expect(first.body.phone).toBe('+201011112222');
    expect(first.body.birthDate).toBe('1990-05-01');
    const many = await Promise.all([1, 2, 3, 4, 5].map((i) => reception.post('/api/v1/patients', { fullNameAr: `مريض رقم ${i}` })));
    expect(many.every((r) => r.status === 201)).toBe(true);
    expect(new Set(many.map((r) => r.body.patientNo)).size).toBe(5);
    // numbering is per lab
    expect((await other.owner.post('/api/v1/patients', { fullNameAr: 'مريض معمل تاني' })).body.patientNo).toBe('P-000001');
  });

  it('warns about a probable duplicate and lets the user confirm', async () => {
    await reception.post('/api/v1/patients', { fullNameAr: 'سارة حسن', nationalId: '29001011234567' });
    const samePhone = await reception.post('/api/v1/patients', { fullNameAr: 'احمد محمود', phone: '010 1111 2222' });
    expect(samePhone.status).toBe(409);
    expect(samePhone.body.error.code).toBe('POSSIBLE_DUPLICATE');
    expect(samePhone.body.error.details.candidates[0].patientNo).toBe('P-000001');
    // a family member on the same phone with another name is not a duplicate
    expect((await reception.post('/api/v1/patients', { fullNameAr: 'منى محمود', phone: '01011112222' })).status).toBe(201);
    expect((await reception.post('/api/v1/patients', { fullNameAr: 'اسم مختلف', nationalId: '29001011234567' })).body.error.code).toBe('POSSIBLE_DUPLICATE');
    expect((await reception.post('/api/v1/patients', { fullNameAr: 'احمد محمود', phone: '01011112222', confirmDuplicate: true })).status).toBe(201);
  });

  it('finds patients by name spelled with or without hamza, by phone and by number', async () => {
    const names = (r: { body: { items: { fullNameAr: string }[] } }) => r.body.items.map((i) => i.fullNameAr);
    expect(names(await reception.get(`/api/v1/patients?q=${encodeURIComponent('احمد')}`))).toContain('أحمد محمود علي');
    expect(names(await reception.get('/api/v1/patients?q=01011112222')).length).toBeGreaterThanOrEqual(2);
    expect(names(await reception.get('/api/v1/patients?q=P-000001'))).toEqual(['أحمد محمود علي']);
    // LIKE wildcards are plain characters
    expect((await reception.get('/api/v1/patients?q=%25')).body.total).toBe(0);
    // and another lab's patients never show
    expect(names(await other.owner.get(`/api/v1/patients?q=${encodeURIComponent('احمد')}`))).toEqual([]);
  });

  it('keeps the medical profile behind its own permission and audits every view', async () => {
    const { body: pt } = await reception.get('/api/v1/patients?q=P-000001');
    const id = pt.items[0].id as string;
    expect((await reception.get(`/api/v1/patients/${id}/medical`)).body.error.code).toBe('PERMISSION_DENIED');
    const before = await t.platformDb.auditLog.count({ where: { tenantId: s.lab.id, action: 'patient.medical_view', entityId: id } });
    expect((await s.owner.put(`/api/v1/patients/${id}/medical`, { bloodGroup: 'O+', notes: 'حساسية من البنسلين' })).status).toBe(200);
    expect((await s.owner.put(`/api/v1/patients/${id}/medical`, { pregnancyStatus: 'PREGNANT' })).body.error.code).toBe('PREGNANCY_SEX');
    const m = await s.owner.get(`/api/v1/patients/${id}/medical`);
    expect(m.body).toMatchObject({ bloodGroup: 'O+', notes: 'حساسية من البنسلين' });
    expect(await t.platformDb.auditLog.count({ where: { tenantId: s.lab.id, action: 'patient.medical_view', entityId: id } })).toBe(before + 1);
    // the audit entry carries no medical text
    const log = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'patient.medical_update', entityId: id } });
    expect(JSON.stringify(log)).not.toContain('البنسلين');
  });

  it('lets reception add and read internal notes, and edit contact details', async () => {
    const { body } = await reception.post('/api/v1/patients', { fullNameAr: 'كريم يوسف' });
    expect((await reception.post(`/api/v1/patients/${body.id}/notes`, { body: 'بيفضّل الزيارة المنزلية' })).status).toBe(201);
    const notes = await reception.get(`/api/v1/patients/${body.id}/notes`);
    expect(notes.body[0]).toMatchObject({ body: 'بيفضّل الزيارة المنزلية', author: { fullNameAr: 'موظف اختبار' } });
    const upd = await reception.patch(`/api/v1/patients/${body.id}`, { phone: '01233334444', sex: 'MALE' });
    expect(upd.body).toMatchObject({ phone: '+201233334444', sex: 'MALE', patientNo: body.patientNo });
    expect((await reception.patch(`/api/v1/patients/${body.id}`, { birthDate: '2999-01-01' })).status).toBe(400);
  });

  it('never shows a patient to another lab', async () => {
    const { body } = await reception.get('/api/v1/patients?q=P-000001');
    const id = body.items[0].id as string;
    expect((await other.owner.get(`/api/v1/patients/${id}`)).status).toBe(404);
    expect((await other.owner.patch(`/api/v1/patients/${id}`, { fullNameAr: 'تغيير' })).status).toBe(404);
    expect((await other.owner.get(`/api/v1/patients/${id}/notes`)).status).toBe(404);
    expect((await other.owner.post('/api/v1/patients', { fullNameAr: 'x y', preferredBranchId: s.branchA })).body.error.code).toBe('BRANCH_INVALID');
  });
});
