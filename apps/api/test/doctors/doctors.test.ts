import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';
import { staffSignIn } from '../helpers/staff.js';

const TZ = 'Africa/Cairo';
const labDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + offsetDays * 86_400_000));
/** First day of the month `n` months before this month, and the last day of that month. */
const monthStart = (n: number) => {
  const today = labDay();
  const total = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 - n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-01`;
};
const monthEnd = (n: number) => new Date(new Date(`${monthStart(n - 1)}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% ${tag}\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n`);
const MONEY_KEYS = /revenue|amount|price|fee|commission|percent|total(?!s)|paid|balance/i;

describe('doctors: directory, referral counts, service contracts and fixed-fee payments', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient; // RECEPTION, branch A
  let manager: HostClient; // BRANCH_MANAGER, branch A: referral counts of branch A only
  let accountant: HostClient; // reads contracts, approves and pays
  let admin: HostClient; // LAB_ADMIN: drafts contracts and records invoices
  let sami: string;
  let mona: string;
  let glu: string;
  let pkg: string;
  let p1: string;
  let p2: string;
  let contract: string;
  let pay1: string;
  let pay2: string;

  beforeAll(async () => {
    process.env['FILE_STORAGE_DIR'] = mkdtempSync(join(tmpdir(), 'labflow-files-'));
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    manager = (await staffWith(t, s, { roleKeys: ['BRANCH_MANAGER'], branchIds: [s.branchA] })).c;
    accountant = (await staffWith(t, s, { roleKeys: ['ACCOUNTANT'], branchIds: [s.branchA, s.branchB] })).c;
    admin = (await staffWith(t, s, { roleKeys: ['LAB_ADMIN'], branchIds: [s.branchA, s.branchB] })).c;
    glu = (await s.owner.post('/api/v1/catalog/tests', { code: 'GLU', nameAr: 'سكر', nameEn: 'Glucose', turnaroundHours: 4, price: '80' })).body.id;
    const chol = (await s.owner.post('/api/v1/catalog/tests', { code: 'CHOL', nameAr: 'كوليسترول', nameEn: 'Cholesterol', turnaroundHours: 4, price: '60' })).body.id;
    const tg = (await s.owner.post('/api/v1/catalog/tests', { code: 'TG', nameAr: 'دهون ثلاثية', nameEn: 'Triglycerides', turnaroundHours: 4, price: '70' })).body.id;
    pkg = (await s.owner.post('/api/v1/catalog/packages', { code: 'LIPID', nameAr: 'دهون', nameEn: 'Lipids', testIds: [chol, tg], price: '110' })).body.id;
    p1 = (await s.owner.post('/api/v1/patients', { fullNameAr: 'مريض أول', phone: '01055500101' })).body.id;
    p2 = (await s.owner.post('/api/v1/patients', { fullNameAr: 'مريض تاني', phone: '01055500102' })).body.id;
  });
  afterAll(() => t.close());

  it('keeps a directory of doctors that reception can add to from the order screen', async () => {
    const r = await reception.post('/api/v1/doctors', { fullNameAr: 'د. سامي  عادل', specialty: 'باطنة', phone: '01011112222', clinicName: 'عيادة الشفاء' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ doctorNo: 'D-000001', fullNameAr: 'سامي عادل', phone: '+201011112222', isActive: true });
    sami = r.body.id;
    // same phone or same name: probably the same person
    const dup = await reception.post('/api/v1/doctors', { fullNameAr: 'سامي عادل' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'POSSIBLE_DUPLICATE', details: { candidates: [{ id: sami }] } });
    expect((await reception.post('/api/v1/doctors', { fullNameAr: 'حد تاني', phone: '01011112222' })).body.error.code).toBe('POSSIBLE_DUPLICATE');
    // a licence number belongs to one doctor, even when told to go on
    const m = await s.owner.post('/api/v1/doctors', { fullNameAr: 'دكتورة منى فؤاد', fullNameEn: 'Dr. Mona Fouad', licenseNo: 'EG-123', specialty: 'أطفال' });
    expect(m.body).toMatchObject({ doctorNo: 'D-000002', fullNameAr: 'منى فؤاد', fullNameEn: 'Mona Fouad' });
    mona = m.body.id;
    expect((await s.owner.post('/api/v1/doctors', { fullNameAr: 'أي حد', licenseNo: 'eg-123', confirmDuplicate: true })).body.error.code).toBe('LICENSE_EXISTS');
    expect((await s.owner.post('/api/v1/doctors', { fullNameAr: 'د.' })).status).toBe(400);
    expect((await s.owner.post('/api/v1/doctors', { fullNameAr: 'سامي', commissionPercent: 10 })).status).toBe(400);

    // reception can add, not edit
    expect((await reception.patch(`/api/v1/doctors/${sami}`, { specialty: 'قلب' })).body.error.code).toBe('PERMISSION_DENIED');
    expect((await s.owner.patch(`/api/v1/doctors/${sami}`, { specialty: 'قلب' })).body.specialty).toBe('قلب');

    // search by name, number, phone digits, licence
    const names = async (q: string, c = reception) => (await c.get(`/api/v1/doctors?q=${encodeURIComponent(q)}`)).body.map((d: { fullNameAr: string }) => d.fullNameAr);
    expect(await names('سامي')).toEqual(['سامي عادل']);
    expect(await names('D-000002')).toEqual(['منى فؤاد']);
    expect(await names('1111222')).toEqual(['سامي عادل']);
    expect(await names('EG-123')).toEqual(['منى فؤاد']);

    // a stopped doctor leaves the default list but stays on record
    const ghost = (await s.owner.post('/api/v1/doctors', { fullNameAr: 'دكتور قديم' })).body.id;
    await s.owner.patch(`/api/v1/doctors/${ghost}`, { isActive: false });
    expect(await names('قديم')).toEqual([]);
    expect((await reception.get('/api/v1/doctors?active=all')).body).toHaveLength(3);

    // nobody else sees the directory
    const nurse = (await staffWith(t, s, { permissions: ['patients.read'] })).c;
    expect((await nurse.get('/api/v1/doctors')).body.error.code).toBe('PERMISSION_DENIED');
    expect((await other.owner.get(`/api/v1/doctors/${sami}`)).status).toBe(404);
    expect((await other.owner.get('/api/v1/doctors?active=all')).body).toEqual([]);
    expect((await other.owner.patch(`/api/v1/doctors/${sami}`, { isActive: false })).status).toBe(404);
    expect(await t.platformDb.auditLog.count({ where: { tenantId: s.lab.id, action: 'doctor.create' } })).toBe(3);

    // later used to check that an inactive doctor is refused on orders
    expect((await reception.post('/api/v1/orders', { patientId: p1, branchId: s.branchA, items: [{ testId: glu }], referringDoctorId: ghost })).body.error.code).toBe('DOCTOR_INACTIVE');
  });

  it('records who referred an order and counts referrals without any money', async () => {
    const order = (c: HostClient, body: Record<string, unknown>) => c.post('/api/v1/orders', { branchId: s.branchA, items: [{ testId: glu }], ...body });
    const o1 = await order(reception, { patientId: p1, referringDoctorId: sami, items: [{ testId: glu }, { packageId: pkg }] }); // 3 tests
    expect(o1.status).toBe(201);
    expect(o1.body.referringDoctor).toMatchObject({ id: sami, doctorNo: 'D-000001', fullNameAr: 'سامي عادل' });
    expect((await order(reception, { patientId: p1, referringDoctorId: sami })).status).toBe(201); // 1 test
    expect((await order(reception, { patientId: p2, referringDoctorId: sami })).status).toBe(201); // 1 test
    expect((await s.owner.post('/api/v1/orders', { patientId: p2, branchId: s.branchB, items: [{ testId: glu }], referringDoctorId: sami })).status).toBe(201); // branch B
    const cancelled = await order(reception, { patientId: p2, referringDoctorId: sami });
    expect((await s.owner.post(`/api/v1/orders/${cancelled.body.id}/cancel`, { reason: 'اتسجل بالغلط' })).status).toBe(200);
    const plain = await order(reception, { patientId: p1 });
    expect(plain.body.referringDoctor).toBeNull();
    // another lab's doctor does not exist here
    const foreign = (await other.owner.post('/api/v1/doctors', { fullNameAr: 'دكتور معمل تاني' })).body.id;
    expect((await order(reception, { patientId: p1, referringDoctorId: foreign })).body.error.code).toBe('DOCTOR_INVALID');

    // the doctor can be set or cleared after registration, by someone who registers orders in that branch
    const set = await reception.put(`/api/v1/orders/${plain.body.id}/referring-doctor`, { doctorId: mona });
    expect(set.status).toBe(200);
    expect(set.body.referringDoctor.fullNameAr).toBe('منى فؤاد');
    expect((await reception.put(`/api/v1/orders/${plain.body.id}/referring-doctor`, { doctorId: foreign })).body.error.code).toBe('DOCTOR_INVALID');
    expect((await reception.put(`/api/v1/orders/${cancelled.body.id}/referring-doctor`, { doctorId: mona })).body.error.code).toBe('ORDER_CANCELLED');
    expect((await other.owner.put(`/api/v1/orders/${plain.body.id}/referring-doctor`, { doctorId: null })).status).toBe(404);
    expect((await reception.put(`/api/v1/orders/${plain.body.id}/referring-doctor`, { doctorId: null })).body.referringDoctor).toBeNull();
    await reception.put(`/api/v1/orders/${plain.body.id}/referring-doctor`, { doctorId: mona });
    expect(await t.platformDb.auditLog.count({ where: { tenantId: s.lab.id, action: 'order.referring_doctor', entityId: plain.body.id } })).toBe(3);

    // the whole lab: 4 orders (the cancelled one does not count), 2 patients, 6 tests; months with nothing are zeros
    const all = await s.owner.get(`/api/v1/doctors/${sami}/referral-stats`);
    expect(all.status).toBe(200);
    expect(all.body.totals).toEqual({ orders: 4, patients: 2, tests: 6 });
    expect(all.body.months).toHaveLength(12);
    expect(all.body.months.at(-1)).toEqual({ month: labDay().slice(0, 7), orders: 4, patients: 2, tests: 6 });
    expect(all.body.months[0]).toEqual({ month: monthStart(11).slice(0, 7), orders: 0, patients: 0, tests: 0 });
    expect(all.body.branches.map((b: { orders: number }) => b.orders)).toEqual([3, 1]);
    // counts only: no money anywhere in the answer
    const keys = JSON.stringify(all.body).match(/"[A-Za-z]+":/g)!;
    expect(keys.filter((k) => MONEY_KEYS.test(k))).toEqual([]);
    expect(JSON.stringify(all.body)).not.toMatch(/\d+\.\d{2}/);

    // a branch manager sees their branch only
    expect((await manager.get(`/api/v1/doctors/${sami}/referral-stats`)).body.totals).toEqual({ orders: 3, patients: 2, tests: 5 });
    expect((await manager.get(`/api/v1/doctors/${sami}/referral-stats?branchId=${s.branchB}`)).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await reception.get(`/api/v1/doctors/${sami}/referral-stats`)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await s.owner.get(`/api/v1/doctors/${sami}/referral-stats?from=2026-05-01&to=2026-04-01`)).status).toBe(400);
    expect((await s.owner.get(`/api/v1/doctors/${sami}/referral-stats?from=2020-01-01`)).body.error.code).toBe('RANGE_TOO_LONG');
    expect((await other.owner.get(`/api/v1/doctors/${sami}/referral-stats`)).status).toBe(404);

    // ranking for the period
    const rank = await accountant.get('/api/v1/doctors/referrals');
    expect(rank.body.doctors.map((d: { fullNameAr: string; orders: number; patients: number }) => [d.fullNameAr, d.orders, d.patients])).toEqual([
      ['سامي عادل', 4, 2],
      ['منى فؤاد', 1, 1],
    ]);
    expect(rank.body.withoutDoctor).toEqual({ orders: 0 });
    expect(JSON.stringify(rank.body).match(/"[A-Za-z]+":/g)!.filter((k) => MONEY_KEYS.test(k))).toEqual([]);
    expect((await manager.get(`/api/v1/doctors/referrals?branchId=${s.branchA}`)).body.doctors.map((d: { orders: number }) => d.orders)).toEqual([3, 1]);
    expect((await other.owner.get('/api/v1/doctors/referrals')).body.doctors).toEqual([]);
  });

  it('drafts a contract for documented services at a fixed fee, activated by a second person', async () => {
    const body = {
      doctorId: sami,
      type: 'QUALITY_ADVISORY',
      serviceDescription: 'مراجعة شهرية لإجراءات الجودة الداخلية وتدريب الفنيين على ضبط الأجهزة',
      startDate: monthStart(3),
      endDate: labDay(300),
      fixedFeeAmount: '3000',
      feeBasis: 'PER_MONTH',
    };
    // no percentages, no per-patient or per-order fees, no extra fields
    expect((await admin.post('/api/v1/doctor-contracts', { ...body, feeBasis: 'PER_PATIENT' })).status).toBe(400);
    expect((await admin.post('/api/v1/doctor-contracts', { ...body, feeBasis: 'PERCENT_OF_REVENUE' })).status).toBe(400);
    expect((await admin.post('/api/v1/doctor-contracts', { ...body, commissionPercent: '10' })).status).toBe(400);
    expect((await admin.post('/api/v1/doctor-contracts', { ...body, fixedFeeAmount: '0' })).status).toBe(400);
    expect((await admin.post('/api/v1/doctor-contracts', { ...body, fixedFeeAmount: '10%' })).status).toBe(400);
    expect((await admin.post('/api/v1/doctor-contracts', { ...body, serviceDescription: 'استشارات' })).status).toBe(400);
    expect((await admin.post('/api/v1/doctor-contracts', { ...body, endDate: monthStart(4) })).status).toBe(400);
    expect((await admin.post('/api/v1/doctor-contracts', { ...body, endDate: labDay(-1) })).body.error.code).toBe('CONTRACT_ENDED');
    expect((await admin.post('/api/v1/doctor-contracts', { ...body, doctorId: (await other.owner.get('/api/v1/doctors?active=all')).body[0].id })).body.error.code).toBe('DOCTOR_INVALID');
    // who may draft: contracts.manage held for the whole lab
    expect((await accountant.post('/api/v1/doctor-contracts', body)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await reception.get('/api/v1/doctor-contracts')).body.error.code).toBe('PERMISSION_DENIED');
    const roles = await s.owner.post('/api/v1/roles', { nameAr: `فرع ${randomInt(1e9)}`, nameEn: `Branch ${randomInt(1e9)}`, branchScoped: true, permissions: ['doctors.contracts.read'] });
    expect(roles.status).toBe(201);
    const phone = `010${String(randomInt(1e8)).padStart(8, '0')}`;
    const u = await s.owner.post('/api/v1/staff', { fullNameAr: 'قارئ عقود فرع', phone, branchIds: [s.branchA], roles: [{ roleId: roles.body.id, branchId: s.branchA }] });
    expect(u.status).toBe(201);
    await new HostClient(t.app, s.lab.host).post('/api/v1/auth/staff/password-setup', { token: (u.body.setup.link as string).split('#t=')[1]!, password: 'staff password long' });
    const branchReader = (await staffSignIn(t, s.lab.host, phone, 'staff password long')).c;
    expect((await branchReader.get('/api/v1/doctor-contracts')).body.error.code).toBe('OUT_OF_SCOPE');

    const c = await admin.post('/api/v1/doctor-contracts', body);
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ status: 'DRAFT', fixedFeeAmount: '3000.00', feeCurrency: 'EGP', feeBasis: 'PER_MONTH', documents: [], payments: [], doctor: { id: sami } });
    expect(c.body.contractNo).toMatch(/^CTR-\d{4}-00001$/);
    contract = c.body.id;
    expect(Object.keys(c.body).filter((k) => /commission|percent|share|referr/i.test(k))).toEqual([]);

    // a draft can be changed; it needs the signed contract and someone else to approve it
    expect((await admin.patch(`/api/v1/doctor-contracts/${contract}`, { fixedFeeAmount: '2500' })).body.fixedFeeAmount).toBe('2500.00');
    expect((await s.owner.post(`/api/v1/doctor-contracts/${contract}/approve`)).body.error.code).toBe('CONTRACT_UNDOCUMENTED');
    const doc = await admin.post(`/api/v1/doctor-contracts/${contract}/documents?title=${encodeURIComponent('العقد الموقّع')}`, pdf('contract'), { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent('عقد.pdf') });
    expect(doc.status).toBe(201);
    expect(doc.body.documents).toMatchObject([{ title: 'العقد الموقّع', fileName: 'عقد.pdf', mime: 'application/pdf' }]);
    const extra = await admin.post(`/api/v1/doctor-contracts/${contract}/documents`, pdf('annex'), { 'Content-Type': 'application/pdf', 'X-File-Name': 'annex.pdf' });
    expect(extra.body.documents.map((d: { title: string }) => d.title)).toEqual(['العقد الموقّع', 'annex']);
    expect((await admin.delete(`/api/v1/doctor-contracts/${contract}/documents/${extra.body.documents[1].id}`)).body.documents).toHaveLength(1);
    expect((await admin.post(`/api/v1/doctor-contracts/${contract}/documents`, Buffer.from('<html>'), { 'Content-Type': 'application/pdf' })).body.error.code).toBe('FILE_TYPE_NOT_ALLOWED');
    expect((await admin.post(`/api/v1/doctor-contracts/${contract}/approve`)).body.error.code).toBe('SELF_APPROVAL');

    const ok = await s.owner.post(`/api/v1/doctor-contracts/${contract}/approve`);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'ACTIVE', approvedBy: { fullNameAr: expect.any(String) }, expiringSoon: false });
    expect((await s.owner.post(`/api/v1/doctor-contracts/${contract}/approve`)).body.error.code).toBe('CONTRACT_DECIDED');
    // what was signed stays as it is
    expect((await admin.patch(`/api/v1/doctor-contracts/${contract}`, { fixedFeeAmount: '9000' })).body.error.code).toBe('CONTRACT_LOCKED');
    expect((await admin.delete(`/api/v1/doctor-contracts/${contract}`)).body.error.code).toBe('CONTRACT_LOCKED');
    expect((await admin.delete(`/api/v1/doctor-contracts/${contract}/documents/${doc.body.documents[0].id}`)).body.error.code).toBe('CONTRACT_LOCKED');

    const file = await accountant.get(`/api/v1/doctor-contracts/${contract}/documents/${doc.body.documents[0].id}`);
    expect(file.status).toBe(200);
    expect(file.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.compare(file.body as Buffer, pdf('contract'))).toBe(0);
    expect((await other.owner.get(`/api/v1/doctor-contracts/${contract}`)).status).toBe(404);
    expect((await other.owner.get(`/api/v1/doctor-contracts/${contract}/documents/${doc.body.documents[0].id}`)).status).toBe(404);
    expect((await other.owner.get('/api/v1/doctor-contracts')).body.items).toEqual([]);

    // a draft nobody will sign is removed with its documents
    const draft = await admin.post('/api/v1/doctor-contracts', { ...body, doctorId: mona, type: 'TRAINING_SERVICES', feeBasis: 'PER_SESSION', fixedFeeAmount: '800' });
    const d2 = await admin.post(`/api/v1/doctor-contracts/${draft.body.id}/documents`, pdf('draft'), { 'Content-Type': 'application/pdf' });
    const fileId = (await t.platformDb.doctorContractDocument.findFirstOrThrow({ where: { id: d2.body.documents[0].id } })).fileId;
    expect((await admin.delete(`/api/v1/doctor-contracts/${draft.body.id}`)).body).toEqual({ deleted: true });
    expect((await admin.get(`/api/v1/doctor-contracts/${draft.body.id}`)).status).toBe(404);
    expect((await t.platformDb.storedFile.findUniqueOrThrow({ where: { id: fileId } })).deletedAt).not.toBeNull();

    const list = await accountant.get('/api/v1/doctor-contracts');
    expect(list.body.items.map((x: { contractNo: string; status: string }) => x.status)).toEqual(['ACTIVE']);
    expect((await accountant.get('/api/v1/doctor-contracts?status=DRAFT')).body.items).toEqual([]);
    expect(list.body.counts).toEqual({ drafts: 0, expiring: 0, paymentsToApprove: 0, paymentsToPay: 0 });
    for (const a of ['doctor_contract.create', 'doctor_contract.approve', 'doctor_contract.delete']) {
      expect(await t.platformDb.auditLog.count({ where: { tenantId: s.lab.id, action: a } })).toBeGreaterThan(0);
    }
  });

  it('pays documented services within the contract and its fixed fee, approved by someone else and paid by transfer', async () => {
    const upload = async (c: HostClient, tag: string) => (await c.post('/api/v1/doctor-payments/invoice-files', pdf(tag), { 'Content-Type': 'application/pdf', 'X-File-Name': `${tag}.pdf` })).body.fileId as string;
    const submit = async (body: Record<string, unknown>, c = admin) =>
      c.post('/api/v1/doctor-payments', {
        contractId: contract, serviceDescription: 'مراجعة الجودة الشهرية', servicePeriodStart: monthStart(1), servicePeriodEnd: monthEnd(1),
        units: 1, supplierInvoiceNo: 'INV-1', amount: '2500', invoiceFileId: await upload(c, String(randomInt(1e9))), ...body,
      });

    expect((await submit({ amount: '2500.01' })).body.error).toMatchObject({ code: 'OVER_CONTRACT_FEE', details: { max: '2500.00' } });
    expect((await submit({ units: 2 })).body.error).toMatchObject({ code: 'UNITS_EXCEED_PERIOD', details: { months: 1 } });
    expect((await submit({ servicePeriodStart: monthStart(4), servicePeriodEnd: monthEnd(4) })).body.error.code).toBe('PERIOD_OUTSIDE_CONTRACT');
    expect((await submit({ servicePeriodStart: labDay(), servicePeriodEnd: labDay(5) })).body.error.code).toBe('PERIOD_NOT_OVER');
    expect((await submit({ servicePeriodEnd: monthStart(2) })).status).toBe(400);
    expect((await submit({ amount: '-5' })).status).toBe(400);
    // the invoice must be a file this person just uploaded for it
    const ownerFile = await upload(s.owner, 'owner');
    expect((await submit({ invoiceFileId: ownerFile })).body.error.code).toBe('INVOICE_FILE_INVALID');
    expect((await submit({ invoiceFileId: '00000000-0000-7000-8000-000000000000' })).body.error.code).toBe('INVOICE_FILE_INVALID');
    expect((await accountant.post('/api/v1/doctor-payments/invoice-files', pdf('x'), { 'Content-Type': 'application/pdf' })).body.error.code).toBe('PERMISSION_DENIED');

    const first = await submit({});
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ status: 'SUBMITTED', amount: '2500.00', currency: 'EGP', units: 1, servicePeriodStart: monthStart(1), contract: { contractNo: expect.stringMatching(/^CTR-/) } });
    expect(first.body.paymentNo).toMatch(/^DSP-\d{4}-00001$/);
    pay1 = first.body.id;
    // the same month twice, the same doctor invoice twice, or the same file twice
    expect((await submit({ supplierInvoiceNo: 'INV-2' })).body.error.code).toBe('PERIOD_ALREADY_BILLED');
    expect((await submit({ servicePeriodStart: monthStart(0), servicePeriodEnd: labDay(), supplierInvoiceNo: 'inv-1' })).body.error.code).toBe('INVOICE_DUPLICATE');
    const usedFile = (await t.platformDb.doctorServicePayment.findUniqueOrThrow({ where: { id: pay1 } })).invoiceFileId;
    expect((await submit({ servicePeriodStart: monthStart(0), servicePeriodEnd: labDay(), supplierInvoiceNo: 'INV-9', invoiceFileId: usedFile })).body.error.code).toBe('INVOICE_FILE_INVALID');

    const second = await submit({ servicePeriodStart: monthStart(3), servicePeriodEnd: monthEnd(2), units: 2, amount: '5000', supplierInvoiceNo: 'INV-2' });
    expect(second.status).toBe(201);
    pay2 = second.body.id;

    // a different person decides; recording and deciding are never the same person
    expect((await admin.post(`/api/v1/doctor-payments/${pay1}/approve`)).body.error.code).toBe('SELF_APPROVAL');
    expect((await reception.get('/api/v1/doctor-payments')).body.error.code).toBe('PERMISSION_DENIED');
    expect((await reception.post(`/api/v1/doctor-payments/${pay1}/approve`)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await other.owner.post(`/api/v1/doctor-payments/${pay1}/approve`)).status).toBe(404);
    expect((await accountant.post(`/api/v1/doctor-payments/${pay1}/pay`, { method: 'BANK_TRANSFER', reference: 'TRX-1' })).body.error.code).toBe('PAYMENT_NOT_PAYABLE');
    expect((await accountant.post(`/api/v1/doctor-payments/${pay1}/approve`)).body).toMatchObject({ status: 'APPROVED', approvedBy: { fullNameAr: expect.any(String) } });
    expect((await accountant.post(`/api/v1/doctor-payments/${pay1}/approve`)).body.error.code).toBe('PAYMENT_DECIDED');
    expect((await accountant.post(`/api/v1/doctor-payments/${pay2}/reject`, {})).status).toBe(400);
    expect((await accountant.post(`/api/v1/doctor-payments/${pay2}/reject`, { reason: 'الفاتورة مش مختومة' })).body).toMatchObject({ status: 'REJECTED', rejectionReason: 'الفاتورة مش مختومة' });

    // paid only by a traceable transfer with its reference
    expect((await accountant.post(`/api/v1/doctor-payments/${pay1}/pay`, { method: 'CASH' })).status).toBe(400);
    expect((await accountant.post(`/api/v1/doctor-payments/${pay1}/pay`, { method: 'CARD', reference: 'X-1' })).status).toBe(400);
    expect((await accountant.post(`/api/v1/doctor-payments/${pay1}/pay`, { method: 'BANK_TRANSFER' })).status).toBe(400);
    const paid = await accountant.post(`/api/v1/doctor-payments/${pay1}/pay`, { method: 'INSTAPAY', reference: 'IPN-55501' });
    expect(paid.body).toMatchObject({ status: 'PAID', paymentMethod: 'INSTAPAY', paymentReference: 'IPN-55501', paidBy: { fullNameAr: expect.any(String) } });
    expect((await accountant.post(`/api/v1/doctor-payments/${pay1}/pay`, { method: 'INSTAPAY', reference: 'IPN-55501' })).body.error.code).toBe('PAYMENT_NOT_PAYABLE');
    expect((await accountant.post(`/api/v1/doctor-payments/${pay2}/pay`, { method: 'INSTAPAY', reference: 'IPN-1' })).body.error.code).toBe('PAYMENT_NOT_PAYABLE');

    // the fee is a lab expense: it lowers the lab-wide net, and is left out of single-branch views
    const today = labDay();
    const fin = await s.owner.get(`/api/v1/finance/reports/summary?from=${today}&to=${today}`);
    expect(fin.body.totals).toMatchObject({ doctorServices: '2500.00', doctorServiceCount: 1, netAfterExpenses: '-2500.00' });
    expect(fin.body.daily.find((d: { date: string }) => d.date === today)).toMatchObject({ doctorServices: '2500.00', netAfterExpenses: '-2500.00' });
    expect((await s.owner.get(`/api/v1/finance/reports/summary?from=${today}&to=${today}&branchId=${s.branchA}`)).body.totals).toMatchObject({ doctorServices: null, netAfterExpenses: '0.00' });

    // a rejected invoice frees its period and its number to be entered again
    const again = await submit({ servicePeriodStart: monthStart(3), servicePeriodEnd: monthEnd(2), units: 2, amount: '5000', supplierInvoiceNo: 'INV-2' });
    expect(again.status).toBe(201);

    const inv = await accountant.get(`/api/v1/doctor-payments/${pay1}/invoice`);
    expect(inv.status).toBe(200);
    expect(inv.headers['content-type']).toBe('application/pdf');
    expect((await other.owner.get(`/api/v1/doctor-payments/${pay1}/invoice`)).status).toBe(404);
    expect((await other.owner.get('/api/v1/doctor-payments')).body.items).toEqual([]);

    const list = await accountant.get(`/api/v1/doctor-payments?doctorId=${sami}`);
    expect(list.body.totals).toMatchObject({ SUBMITTED: { count: 1, amount: '5000.00' }, REJECTED: { count: 1 }, PAID: { count: 1, amount: '2500.00' } });
    const detail = await accountant.get(`/api/v1/doctor-contracts/${contract}`);
    expect(detail.body.totals).toEqual({ submitted: '5000.00', approved: '0.00', paid: '2500.00' });
    expect((await accountant.get('/api/v1/doctor-contracts')).body.counts).toMatchObject({ paymentsToApprove: 1, paymentsToPay: 0 });
    // nothing about this money comes from orders, patients or referrals
    expect(JSON.stringify(detail.body)).not.toMatch(/patient|order|referr/i);

    // ending the contract stops new invoices; the record and its documents stay
    expect((await admin.post(`/api/v1/doctor-contracts/${contract}/terminate`, {})).status).toBe(400);
    const end = await admin.post(`/api/v1/doctor-contracts/${contract}/terminate`, { reason: 'انتهى التعاون باتفاق الطرفين' });
    expect(end.body).toMatchObject({ status: 'TERMINATED', terminationReason: 'انتهى التعاون باتفاق الطرفين', terminatedBy: { fullNameAr: expect.any(String) } });
    expect((await submit({ servicePeriodStart: monthStart(0), servicePeriodEnd: labDay(), supplierInvoiceNo: 'INV-3' })).body.error.code).toBe('CONTRACT_NOT_ACTIVE');
    expect((await admin.post(`/api/v1/doctor-contracts/${contract}/documents`, pdf('late'), { 'Content-Type': 'application/pdf' })).body.error.code).toBe('CONTRACT_LOCKED');
    expect((await admin.post(`/api/v1/doctor-contracts/${contract}/terminate`, { reason: 'مرة تانية' })).body.error.code).toBe('CONTRACT_NOT_ACTIVE');

    for (const a of ['doctor_payment.submit', 'doctor_payment.approve', 'doctor_payment.reject', 'doctor_payment.pay', 'doctor_contract.terminate']) {
      expect(await t.platformDb.auditLog.count({ where: { tenantId: s.lab.id, action: a } })).toBeGreaterThan(0);
    }
  });

  it('the database itself refuses self-approval and untraceable payments', async () => {
    const row = await t.platformDb.doctorServicePayment.findUniqueOrThrow({ where: { id: pay2 } });
    await expect(
      t.platformDb.doctorServicePayment.create({
        data: { ...row, id: undefined, paymentNo: 'DSP-X-1', supplierInvoiceNo: 'X-1', status: 'APPROVED', approvedById: row.createdById, approvedAt: new Date(), rejectionReason: null },
      }),
    ).rejects.toThrow(/two_person/);
    await expect(
      t.platformDb.doctorServicePayment.update({ where: { id: pay1 }, data: { paymentMethod: 'CASH' } }),
    ).rejects.toThrow(/paid_check/);
    await expect(t.platformDb.doctorContract.update({ where: { id: contract }, data: { fixedFeeAmount: '0' } })).rejects.toThrow(/fee_check/);
  });

  it('has no place in the data model for commissions or referral-based pay', () => {
    const schema = readFileSync(new URL('../../../../prisma/schema.prisma', import.meta.url), 'utf8');
    const block = (kind: 'model' | 'enum', name: string) => schema.match(new RegExp(`^${kind} ${name} \\{([\\s\\S]*?)^\\}`, 'm'))![1]!;
    const fields = (name: string) =>
      block('model', name)
        .split('\n')
        .map((l) => l.trim().split(/\s+/)[0]!)
        .filter((f) => f && !f.startsWith('//') && !f.startsWith('@@'));
    for (const m of ['Doctor', 'DoctorContract', 'DoctorContractDocument', 'DoctorServicePayment', 'DoctorPatientAccess', 'Order', 'OrderItem', 'Invoice']) {
      expect(fields(m).filter((f) => /commission|percent|share|referral|bonus|incentive|kickback|rebate/i.test(f))).toEqual([]);
    }
    expect(block('enum', 'FeeBasis').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'))).toEqual(['PER_MONTH', 'PER_SESSION', 'PER_DELIVERABLE']);
  });
});
