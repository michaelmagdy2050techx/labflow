import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { endOfLabDay } from '../../src/consents/consents.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';
import { outbox } from '../helpers/registration.js';

const TZ = 'Africa/Cairo';
const labDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + offsetDays * 86_400_000));
const codeIn = (text: string) => /\n(\d{6})\n/.exec(text)?.[1] ?? null;
const POLICY_V1 = 'المعمل بيسجل بياناتك عشان يعملك التحاليل ويطلعلك النتايج، ومبيدّيهاش لحد من غير إذنك إلا لو القانون طلب كده.';
const POLICY_V2 = `${POLICY_V1}\nوبنحتفظ بالنتايج المدة اللي القانون بيحددها.`;

type Consent = { type: string; state: string; outdated: boolean; currentVersion: string | null; last: { granted: boolean; withdrawn: boolean; version: string; by: { kind: string; name: string | null } } | null };
type View = {
  changed?: boolean;
  policy: { version: string } | null;
  consents: Consent[];
  doctors: { doctor: { id: string; fullNameAr: string }; state: string; expiresOn: string | null; by: { kind: string; name: string | null } }[];
  history: { type: string; granted: boolean; withdrawn: boolean; version: string; doctor: { id: string } | null; by: { kind: string; name: string | null } }[];
};
const of = (v: View, type: string) => v.consents.find((c) => c.type === type)!;

describe('patient consents and the privacy policy', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient;
  let receptionId: string;
  let tech: HostClient;
  let reviewer: HostClient;
  let glu: string;
  let patient: string;

  let n = 0;
  const newPatient = async (extra: Record<string, unknown> = {}, by: HostClient = s.owner) => {
    n += 1;
    const r = await by.post('/api/v1/patients', { fullNameAr: `مريض موافقات ${n}`, sex: 'FEMALE', birthDate: '1990-03-03', phone: `0102${String(Date.now()).slice(-6)}${n % 10}`, ...extra });
    return r;
  };
  const decide = (c: HostClient, id: string, body: Record<string, unknown>) => c.post(`/api/v1/patients/${id}/consents`, body);
  const view = async (c: HostClient, id: string) => (await c.get(`/api/v1/patients/${id}/consents`)).body as View;

  /** an order with one glucose result, entered and approved, ready to release */
  const approvedOrder = async (patientId: string) => {
    const o = (await s.owner.post('/api/v1/orders', { patientId, branchId: s.branchA, items: [{ testId: glu }] })).body.id as string;
    const [sp] = (await reception.post(`/api/v1/orders/${o}/specimens/generate`)).body.specimens;
    await reception.post(`/api/v1/specimens/${sp.id}/collect`);
    await tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA });
    const r = (await tech.get(`/api/v1/orders/${o}/results`)).body.results[0];
    expect((await tech.put(`/api/v1/results/${r.id}`, { value: '90', version: 0 })).status).toBe(200);
    expect((await reviewer.post(`/api/v1/results/${r.id}/approve`, { decision: 'APPROVED' })).status).toBe(200);
    return o;
  };

  const signIn = async (email: string) => {
    const c = new HostClient(t.app, s.lab.host);
    await t.redis.del(...(await t.redis.keys('rl:portal-*-ip:*')), `rl:portal-code:${s.lab.id}:${email}`);
    const r = await c.post('/api/v1/portal/auth/code', { email });
    expect(r.status).toBe(200);
    const mail = outbox(t).filter((m) => m.to === email).at(-1)!;
    const v = await c.post('/api/v1/portal/auth/verify', { email, verificationId: r.body.verificationId, code: codeIn(mail.text) });
    expect(v.status).toBe(200);
    return c;
  };

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    await t.platformDb.tenantEntitlementOverride.create({ data: { tenantId: s.lab.id, featureKey: 'module.online_booking', enabled: true, reason: 'test' } });
    ({ c: reception, id: receptionId } = await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] }));
    tech = (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchA] })).c;
    reviewer = (await staffWith(t, s, { roleKeys: ['AUTHORIZED_REVIEWER'], branchIds: [s.branchA] })).c;
    const serum = (await s.owner.post('/api/v1/catalog/specimen-types', { code: 'SERUM', nameAr: 'سيرم', nameEn: 'Serum' })).body.id;
    glu = (await s.owner.post('/api/v1/catalog/tests', { code: 'GLU', nameAr: 'جلوكوز صائم', nameEn: 'Fasting glucose', turnaroundHours: 24, price: '50', specimenTypeId: serum, defaultUnit: 'mg/dL', decimals: 0 })).body.id;
    patient = (await newPatient()).body.id;
  });
  afterAll(() => t.close());

  it('starts with nothing on file, and needs a published policy before anyone can agree to it', async () => {
    const v = await view(reception, patient);
    expect(v.policy).toBeNull();
    expect(v.consents.map((c) => [c.type, c.state])).toEqual([['DATA_PROCESSING', 'NONE'], ['RESULT_MESSAGES', 'NONE'], ['MARKETING_MESSAGES', 'NONE']]);
    expect(v.doctors).toEqual([]);
    expect(v.history).toEqual([]);
    expect((await decide(reception, patient, { type: 'DATA_PROCESSING', granted: true })).body.error.code).toBe('POLICY_MISSING');
    expect((await s.owner.get('/api/v1/privacy-policy')).body).toEqual({ current: null, versions: [] });
    expect((await new HostClient(t.app, s.lab.host).get('/api/v1/public/privacy-policy')).body).toEqual({ policy: null });
  });

  it('publishes the privacy policy in numbered versions that stay readable', async () => {
    expect((await reception.post('/api/v1/privacy-policy', { content: POLICY_V1 })).status).toBe(403);
    expect((await s.owner.post('/api/v1/privacy-policy', { content: 'قصير' })).status).toBe(400);
    const v1 = await s.owner.post('/api/v1/privacy-policy', { content: `  ${POLICY_V1.replace('\n', '\r\n')}  ` });
    expect(v1.status).toBe(201);
    expect(v1.body.current).toMatchObject({ version: '1', content: POLICY_V1 });
    expect((await s.owner.post('/api/v1/privacy-policy', { content: POLICY_V1 })).body.error.code).toBe('POLICY_UNCHANGED');

    // anyone on the lab's site can read it; another lab's site shows its own (none)
    const pub = await new HostClient(t.app, s.lab.host).get('/api/v1/public/privacy-policy');
    expect(pub.body.policy).toMatchObject({ version: '1', content: POLICY_V1 });
    expect((await new HostClient(t.app, other.lab.host).get('/api/v1/public/privacy-policy')).body).toEqual({ policy: null });
    expect((await reception.get('/api/v1/privacy-policy')).body.current.version).toBe('1');
    expect((await reception.get('/api/v1/privacy-policy/versions/1')).body.content).toBe(POLICY_V1);
    expect((await reception.get('/api/v1/privacy-policy/versions/7')).status).toBe(404);
    const log = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'privacy_policy.publish' } });
    expect(log?.metadata).toEqual({ version: '1' });
  });

  it('records decisions as new entries, skips repeats, and keeps who, when and which version', async () => {
    const a = (await decide(reception, patient, { type: 'RESULT_MESSAGES', granted: true })).body as View;
    expect(a.changed).toBe(true);
    expect(of(a, 'RESULT_MESSAGES')).toMatchObject({ state: 'GRANTED', outdated: false, last: { granted: true, version: '1', by: { kind: 'STAFF', name: 'موظف اختبار' } } });
    expect(((await decide(reception, patient, { type: 'RESULT_MESSAGES', granted: true })).body as View).changed).toBe(false);

    // a first refusal is kept, so "never asked" and "said no" differ; saying no again changes nothing
    expect(of((await decide(reception, patient, { type: 'MARKETING_MESSAGES', granted: false })).body, 'MARKETING_MESSAGES').state).toBe('REFUSED');
    expect(((await decide(reception, patient, { type: 'MARKETING_MESSAGES', granted: false })).body as View).changed).toBe(false);

    const dp = (await decide(reception, patient, { type: 'DATA_PROCESSING', granted: true, policyVersion: '1' })).body as View;
    expect(of(dp, 'DATA_PROCESSING')).toMatchObject({ state: 'GRANTED', outdated: false, currentVersion: '1', last: { version: '1' } });

    // a new policy version: the earlier agreement still stands but is marked as given to an older text
    expect((await s.owner.post('/api/v1/privacy-policy', { content: POLICY_V2 })).body.current.version).toBe('2');
    expect(of(await view(reception, patient), 'DATA_PROCESSING')).toMatchObject({ state: 'GRANTED', outdated: true, currentVersion: '2' });
    // agreeing after reading the old text is refused
    const stale = await decide(reception, patient, { type: 'DATA_PROCESSING', granted: true, policyVersion: '1' });
    expect(stale.body.error).toMatchObject({ code: 'POLICY_CHANGED', details: { version: '2' } });
    expect(of((await decide(reception, patient, { type: 'DATA_PROCESSING', granted: true, policyVersion: '2' })).body, 'DATA_PROCESSING')).toMatchObject({ outdated: false, last: { version: '2' } });

    const off = (await decide(reception, patient, { type: 'RESULT_MESSAGES', granted: false })).body as View;
    expect(of(off, 'RESULT_MESSAGES').state).toBe('REFUSED');
    // a "no" after a "yes" reads as a withdrawal; a first "no" is a refusal
    expect(of(off, 'RESULT_MESSAGES').last).toMatchObject({ granted: false, withdrawn: true });
    expect(of(off, 'MARKETING_MESSAGES').last).toMatchObject({ granted: false, withdrawn: false });
    expect(off.history.map((h) => [h.type, h.granted, h.withdrawn, h.version])).toEqual([
      ['RESULT_MESSAGES', false, true, '1'], ['DATA_PROCESSING', true, false, '2'], ['DATA_PROCESSING', true, false, '1'], ['MARKETING_MESSAGES', false, false, '1'], ['RESULT_MESSAGES', true, false, '1'],
    ]);

    const rows = await t.platformDb.patientConsent.findMany({ where: { tenantId: s.lab.id, patientId: patient }, orderBy: { at: 'asc' } });
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ type: 'RESULT_MESSAGES', granted: true, recordedByType: 'STAFF', recordedById: receptionId, accountId: null, doctorId: null });
    expect(rows[0]!.ip).toBeTruthy();
    // decisions are never edited or removed
    await expect(t.platformDb.patientConsent.update({ where: { id: rows[0]!.id }, data: { granted: false } })).rejects.toThrow(/append-only/);
    await expect(t.platformDb.patientConsent.delete({ where: { id: rows[0]!.id } })).rejects.toThrow(/append-only/);
    const log = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'patient.consent', entityId: patient }, orderBy: { at: 'asc' } });
    expect(log).toMatchObject({ actorType: 'STAFF', actorId: receptionId, metadata: expect.objectContaining({ type: 'RESULT_MESSAGES', granted: true, policyVersion: '1' }) });
  });

  it('shares results with a chosen doctor until an end date, and stops on withdrawal', async () => {
    const dr = (await s.owner.post('/api/v1/doctors', { fullNameAr: 'د. هاني صبري', specialty: 'باطنة' })).body.id as string;
    const idle = (await s.owner.post('/api/v1/doctors', { fullNameAr: 'د. رامي نبيل' })).body.id as string;
    const foreign = (await other.owner.post('/api/v1/doctors', { fullNameAr: 'د. من معمل تاني' })).body.id as string;

    expect((await decide(reception, patient, { type: 'DOCTOR_ACCESS', granted: true })).status).toBe(400);
    expect((await decide(reception, patient, { type: 'RESULT_MESSAGES', granted: true, doctorId: dr })).status).toBe(400);
    expect((await decide(reception, patient, { type: 'RESULT_MESSAGES', granted: true, expiresOn: labDay(5) })).status).toBe(400);
    expect((await decide(reception, patient, { type: 'DOCTOR_ACCESS', granted: true, doctorId: dr, expiresOn: labDay(-1) })).body.error.code).toBe('EXPIRY_PAST');
    expect((await decide(reception, patient, { type: 'DOCTOR_ACCESS', granted: true, doctorId: foreign })).body.error.code).toBe('DOCTOR_INVALID');

    const until = labDay(30);
    const g = (await decide(reception, patient, { type: 'DOCTOR_ACCESS', granted: true, doctorId: dr, expiresOn: until })).body as View;
    expect(g.doctors).toEqual([expect.objectContaining({ doctor: expect.objectContaining({ id: dr, fullNameAr: 'هاني صبري' }), state: 'GRANTED', expiresOn: until })]);
    const open = () => t.platformDb.doctorPatientAccess.findMany({ where: { tenantId: s.lab.id, doctorId: dr, patientId: patient, revokedAt: null } });
    expect(await open()).toEqual([expect.objectContaining({ expiresAt: endOfLabDay(until, TZ) })]);
    expect(((await decide(reception, patient, { type: 'DOCTOR_ACCESS', granted: true, doctorId: dr, expiresOn: until })).body as View).changed).toBe(false);

    // a new end date replaces the open access
    const later = labDay(60);
    expect(((await decide(reception, patient, { type: 'DOCTOR_ACCESS', granted: true, doctorId: dr, expiresOn: later })).body as View).doctors[0]!.expiresOn).toBe(later);
    expect(await open()).toEqual([expect.objectContaining({ expiresAt: endOfLabDay(later, TZ) })]);
    expect(await t.platformDb.doctorPatientAccess.count({ where: { tenantId: s.lab.id, doctorId: dr, patientId: patient } })).toBe(2);

    const w = (await decide(reception, patient, { type: 'DOCTOR_ACCESS', granted: false, doctorId: dr })).body as View;
    expect(w.doctors[0]).toMatchObject({ state: 'REFUSED', expiresOn: null });
    expect(w.history[0]).toMatchObject({ type: 'DOCTOR_ACCESS', granted: false, withdrawn: true, doctor: { id: dr } });
    expect(await open()).toEqual([]);
    expect(((await decide(reception, patient, { type: 'DOCTOR_ACCESS', granted: false, doctorId: dr })).body as View).changed).toBe(false);
    // a doctor never given access needs no refusal on file
    expect(((await decide(reception, patient, { type: 'DOCTOR_ACCESS', granted: false, doctorId: idle })).body as View).doctors.map((d) => d.doctor.id)).toEqual([dr]);
    // a stopped doctor gets no new access
    expect((await s.owner.patch(`/api/v1/doctors/${idle}`, { isActive: false })).status).toBe(200);
    expect((await decide(reception, patient, { type: 'DOCTOR_ACCESS', granted: true, doctorId: idle })).body.error.code).toBe('DOCTOR_INACTIVE');
  });

  it('records agreements given at registration, only for staff allowed to', async () => {
    const r = await newPatient({ consents: { dataProcessing: true, resultMessages: true, policyVersion: '2' } }, reception);
    expect(r.status).toBe(201);
    const v = await view(reception, r.body.id);
    expect(v.consents.map((c) => [c.type, c.state])).toEqual([['DATA_PROCESSING', 'GRANTED'], ['RESULT_MESSAGES', 'GRANTED'], ['MARKETING_MESSAGES', 'NONE']]);

    // the old policy text: nothing is saved, not even the patient
    const before = await t.platformDb.patient.count({ where: { tenantId: s.lab.id } });
    expect((await newPatient({ consents: { dataProcessing: true, policyVersion: '1' } }, reception)).body.error.code).toBe('POLICY_CHANGED');
    expect(await t.platformDb.patient.count({ where: { tenantId: s.lab.id } })).toBe(before);

    const desk = (await staffWith(t, s, { permissions: ['patients.read', 'patients.create'] })).c;
    expect((await newPatient({ consents: { resultMessages: true } }, desk)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await newPatient({ consents: { resultMessages: false } }, desk)).status).toBe(201);
    expect((await desk.get(`/api/v1/patients/${patient}/consents`)).status).toBe(200);
    expect((await decide(desk, patient, { type: 'MARKETING_MESSAGES', granted: true })).status).toBe(403);
    expect((await decide(tech, patient, { type: 'MARKETING_MESSAGES', granted: true })).status).toBe(403);
    const blind = (await staffWith(t, s, { permissions: ['catalog.read'] })).c;
    expect((await blind.get(`/api/v1/patients/${patient}/consents`)).status).toBe(403);
    expect((await blind.get('/api/v1/privacy-policy')).status).toBe(403);
  });

  it('sends result messages only to patients who agreed to them', async () => {
    const email = 'consent.mail@example.com';
    const p = (await newPatient({ email })).body.id as string;
    const o = await approvedOrder(p);
    const rel = await reviewer.post(`/api/v1/orders/${o}/release`, { allowUnpaid: true });
    expect(rel.status).toBe(200);
    expect(rel.body).toMatchObject({ notice: 'NO_CONSENT', notifications: [], order: { patient: { messagesAllowed: false } } });
    expect(outbox(t).filter((m) => m.to === email)).toEqual([]);
    expect((await reception.post(`/api/v1/orders/${o}/notify-patient`)).body.error.code).toBe('NO_CONSENT');
    expect((await reception.post(`/api/v1/orders/${o}/result-link`)).body.error.code).toBe('NO_CONSENT');
    expect((await reception.get(`/api/v1/orders/${o}/patient-notices`)).body).toMatchObject({ patientId: p, messagesAllowed: false, notifications: [] });
    expect(await t.platformDb.reportAccessLink.count({ where: { tenantId: s.lab.id, report: { orderId: o } } })).toBe(0);

    await decide(reception, p, { type: 'RESULT_MESSAGES', granted: true });
    expect((await reception.get(`/api/v1/orders/${o}/patient-notices`)).body.messagesAllowed).toBe(true);
    expect((await tech.get(`/api/v1/orders/${o}/results`)).body.order.patient.messagesAllowed).toBe(true);
    expect((await reception.post(`/api/v1/orders/${o}/notify-patient`)).body.notice).toBe('SENT');
    expect(outbox(t).filter((m) => m.to === email)).toHaveLength(1);

    await decide(reception, p, { type: 'RESULT_MESSAGES', granted: false });
    expect((await reception.post(`/api/v1/orders/${o}/notify-patient`)).body.error.code).toBe('NO_CONSENT');
    expect(outbox(t).filter((m) => m.to === email)).toHaveLength(1);

    // agreed but no email: the lab hands the link over itself
    const q = (await newPatient({ consents: { resultMessages: true } })).body.id as string;
    const o2 = await approvedOrder(q);
    expect((await reviewer.post(`/api/v1/orders/${o2}/release`, { allowUnpaid: true })).body.notice).toBe('NO_EMAIL');
    expect((await reception.post(`/api/v1/orders/${o2}/result-link`)).status).toBe(200);
  });

  it('lets the portal account decide for the people on it, and only stop doctor access', async () => {
    const email = 'consent.portal@example.com';
    const p = (await newPatient({ email })).body.id as string;
    const dr = (await s.owner.post('/api/v1/doctors', { fullNameAr: 'د. سها مراد' })).body.id as string;
    await decide(reception, p, { type: 'DOCTOR_ACCESS', granted: true, doctorId: dr });
    const c = await signIn(email);
    const [req] = (await s.owner.get('/api/v1/portal-links?status=PENDING')).body.items.filter((x: { patient: { id: string } }) => x.patient.id === p);
    expect((await s.owner.post(`/api/v1/portal-links/${req.id}/approve`, { relation: 'SELF' })).status).toBe(200);

    const list = await c.get('/api/v1/portal/consents');
    expect(list.status).toBe(200);
    expect(list.body.policy).toEqual({ version: '2', publishedAt: expect.any(String) });
    expect(list.body.people).toHaveLength(1);
    const me = list.body.people[0];
    expect(me).toMatchObject({ patientId: p, relation: 'SELF', doctors: [expect.objectContaining({ state: 'GRANTED', by: { kind: 'LAB', name: null } })] });
    expect(JSON.stringify(list.body)).not.toContain('موظف اختبار');

    const on = await c.post('/api/v1/portal/consents', { patientId: p, type: 'RESULT_MESSAGES', granted: true });
    expect(on.status).toBe(200);
    expect(on.body.people[0].consents.find((x: Consent) => x.type === 'RESULT_MESSAGES')).toMatchObject({ state: 'GRANTED', last: { by: { kind: 'PORTAL' } } });
    expect((await c.post('/api/v1/portal/consents', { patientId: p, type: 'DATA_PROCESSING', granted: true, policyVersion: '2' })).status).toBe(200);
    const row = await t.platformDb.patientConsent.findFirst({ where: { tenantId: s.lab.id, patientId: p, type: 'RESULT_MESSAGES' } });
    expect(row).toMatchObject({ recordedByType: 'PATIENT', accountId: expect.any(String), recordedById: row!.accountId });
    // staff see that the patient decided it from the portal
    expect(of(await view(reception, p), 'RESULT_MESSAGES').last!.by).toEqual({ kind: 'PORTAL', name: null });

    expect((await c.post('/api/v1/portal/consents', { patientId: p, type: 'DOCTOR_ACCESS', granted: true, doctorId: dr })).body.error.code).toBe('DOCTOR_GRANT_AT_LAB');
    const stop = await c.post('/api/v1/portal/consents', { patientId: p, type: 'DOCTOR_ACCESS', granted: false, doctorId: dr });
    expect(stop.body.people[0].doctors[0].state).toBe('REFUSED');
    expect(await t.platformDb.doctorPatientAccess.count({ where: { tenantId: s.lab.id, doctorId: dr, patientId: p, revokedAt: null } })).toBe(0);

    // only people on the account
    expect((await c.post('/api/v1/portal/consents', { patientId: patient, type: 'MARKETING_MESSAGES', granted: true })).status).toBe(404);
    expect((await new HostClient(t.app, s.lab.host).get('/api/v1/portal/consents')).status).toBe(401);
  });

  it("never shows or changes another lab's patients", async () => {
    expect((await other.owner.get(`/api/v1/patients/${patient}/consents`)).status).toBe(404);
    expect((await decide(other.owner, patient, { type: 'MARKETING_MESSAGES', granted: true })).status).toBe(404);
    expect(await t.platformDb.patientConsent.count({ where: { tenantId: other.lab.id } })).toBe(0);
    expect((await other.owner.get('/api/v1/privacy-policy')).body).toEqual({ current: null, versions: [] });
  });
});
