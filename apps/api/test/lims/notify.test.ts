import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';
import { outbox } from '../helpers/registration.js';

type Notice = { status: string; templateKey: string; to: string | null; reportVersion: number | null };

/** Message text with its links removed: link tokens are random and may contain any digits. */
const withoutLinks = (text: string) => text.replace(/https?:\/\/\S+/g, '');

describe('patient result notices, result links and report verification', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient;
  let tech: HostClient;
  let reviewer: HostClient;
  let glu: string;

  /** a patient who agreed at registration to be told when results are ready */
  const newPatient = async (email: string | null) =>
    (await s.owner.post('/api/v1/patients', {
      fullNameAr: 'سلمى عادل فهمي', sex: 'FEMALE', birthDate: '1988-04-12', phone: `010${String(Date.now()).slice(-8)}`, ...(email ? { email } : {}),
      consents: { resultMessages: true },
    })).body.id as string;

  /** an order with one glucose result, entered and approved, ready to release */
  const approvedOrder = async (patientId: string, value = '95') => {
    const o = (await s.owner.post('/api/v1/orders', { patientId, branchId: s.branchA, items: [{ testId: glu }] })).body.id as string;
    const [sp] = (await reception.post(`/api/v1/orders/${o}/specimens/generate`)).body.specimens;
    await reception.post(`/api/v1/specimens/${sp.id}/collect`);
    await tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA });
    const r = (await tech.get(`/api/v1/orders/${o}/results`)).body.results[0];
    expect((await tech.put(`/api/v1/results/${r.id}`, { value, version: 0 })).status).toBe(200);
    expect((await reviewer.post(`/api/v1/results/${r.id}/approve`, { decision: 'APPROVED' })).status).toBe(200);
    return { order: o, resultId: r.id as string };
  };
  const mailsTo = (to: string) => outbox(t).filter((m) => m.to === to);
  const linkIn = (text: string) => /#t=([\w.-]+)/.exec(text)?.[1] ?? null;
  const codeIn = (text: string) => /\b(\d{6})\b/.exec(text)?.[1] ?? null;

  /** the patient's whole way in: open the link, ask for a code, read it from the inbox, enter it */
  const unlock = async (patient: HostClient, token: string, email: string) => {
    const code = await patient.post('/api/v1/public/results/code', { token });
    expect(code.status).toBe(200);
    const v = await patient.post('/api/v1/public/results/verify', { token, verificationId: code.body.verificationId, code: codeIn(mailsTo(email).at(-1)!.text) });
    expect(v.status).toBe(200);
    return v.body.accessToken as string;
  };

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    tech = (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchA] })).c;
    reviewer = (await staffWith(t, s, { roleKeys: ['AUTHORIZED_REVIEWER'], branchIds: [s.branchA] })).c;
    const serum = (await s.owner.post('/api/v1/catalog/specimen-types', { code: 'SERUM', nameAr: 'سيرم', nameEn: 'Serum' })).body.id;
    glu = (await s.owner.post('/api/v1/catalog/tests', { code: 'GLU', nameAr: 'جلوكوز صائم', nameEn: 'Fasting glucose', turnaroundHours: 24, price: '50', specimenTypeId: serum, defaultUnit: 'mg/dL', decimals: 0 })).body.id;
  });
  afterAll(() => t.close());

  it('emails a link on release, with no test names or values, and the patient opens it with a code', async () => {
    const email = 'salma.notice@example.com';
    const { order } = await approvedOrder(await newPatient(email), '187');
    const rel = await reviewer.post(`/api/v1/orders/${order}/release`, { allowUnpaid: true });
    expect(rel.status).toBe(200);
    expect(rel.body.notice).toBe('SENT');
    expect(rel.body.order.patient.email).toBe('s***@example.com');
    expect(rel.body.notifications[0]).toMatchObject<Partial<Notice>>({ status: 'SENT', templateKey: 'result_ready', to: 's***@example.com', reportVersion: 1 });

    const mail = mailsTo(email).at(-1)!;
    expect(withoutLinks(mail.text)).not.toMatch(/187|جلوكوز|glucose|GLU|mg\/dL/i);
    const token = linkIn(mail.text)!;
    expect(token).toBeTruthy();

    const patient = new HostClient(t.app, s.lab.host);
    const open = await patient.post('/api/v1/public/results/open', { token });
    expect(open.body).toMatchObject({ email: 's***@example.com', lab: { nameAr: expect.any(String) } });
    // the link alone shows nothing
    expect((await patient.post('/api/v1/public/results/report', { token, accessToken: 'x'.repeat(43) })).body.error.code).toBe('RESULT_ACCESS_EXPIRED');

    const code = await patient.post('/api/v1/public/results/code', { token });
    const codeMail = mailsTo(email).at(-1)!;
    expect(codeMail.text.replace(/\b\d{6}\b/g, '')).not.toMatch(/187|جلوكوز/); // the one-time code itself is random digits
    const right = codeIn(codeMail.text)!;
    const wrong = right === '000000' ? '111111' : '000000';
    expect((await patient.post('/api/v1/public/results/verify', { token, verificationId: code.body.verificationId, code: wrong })).body.error.code).toBe('OTP_INVALID');
    const ok = await patient.post('/api/v1/public/results/verify', { token, verificationId: code.body.verificationId, code: right });
    expect(ok.status).toBe(200);
    // a code works once
    expect((await patient.post('/api/v1/public/results/verify', { token, verificationId: code.body.verificationId, code: right })).body.error.code).toBe('OTP_INVALID');

    const rep = await patient.post('/api/v1/public/results/report', { token, accessToken: ok.body.accessToken });
    expect(rep.status).toBe(200);
    expect(rep.body.results).toEqual([expect.objectContaining({ value: '187', unit: 'mg/dL', test: expect.objectContaining({ code: 'GLU' }) })]);
    expect(rep.body.report).toMatchObject({ version: 1, verificationCode: expect.stringMatching(/^[2-9A-HJKMNP-Z]{10}$/) });
    // nothing about who did what inside the lab
    expect(JSON.stringify(rep.body)).not.toMatch(/enteredBy|specimen|resultApprovals|lastDecision|releasedBy/);

    // another lab's host knows nothing about this link or session
    const outsider = new HostClient(t.app, other.lab.host);
    expect((await outsider.post('/api/v1/public/results/open', { token })).body.error.code).toBe('RESULT_LINK_INVALID');
    expect((await outsider.post('/api/v1/public/results/report', { token, accessToken: ok.body.accessToken })).body.error.code).toBe('RESULT_ACCESS_EXPIRED');
    // a token with a wrong secret is refused the same way
    const [linkId] = token.split('.');
    expect((await patient.post('/api/v1/public/results/open', { token: `${linkId}.${'A'.repeat(43)}` })).body.error.code).toBe('RESULT_LINK_INVALID');
  });

  it('stops guessing after five wrong codes, and limits how often codes are sent', async () => {
    const email = 'guess.limit@example.com';
    const { order } = await approvedOrder(await newPatient(email));
    await reviewer.post(`/api/v1/orders/${order}/release`, { allowUnpaid: true });
    const token = linkIn(mailsTo(email).at(-1)!.text)!;
    const patient = new HostClient(t.app, s.lab.host);
    const code = await patient.post('/api/v1/public/results/code', { token });
    const right = codeIn(mailsTo(email).at(-1)!.text)!;
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      expect((await patient.post('/api/v1/public/results/verify', { token, verificationId: code.body.verificationId, code: wrong })).body.error.code).toBe('OTP_INVALID');
    }
    expect((await patient.post('/api/v1/public/results/verify', { token, verificationId: code.body.verificationId, code: right })).body.error.code).toBe('OTP_TOO_MANY_ATTEMPTS');
    await patient.post('/api/v1/public/results/code', { token });
    await patient.post('/api/v1/public/results/code', { token });
    expect((await patient.post('/api/v1/public/results/code', { token })).status).toBe(429);
  });

  it('tells the lab when the patient has no email, and sends once one is added', async () => {
    const pid = await newPatient(null);
    const { order } = await approvedOrder(pid);
    const rel = await reviewer.post(`/api/v1/orders/${order}/release`, { allowUnpaid: true });
    expect(rel.body).toMatchObject({ notice: 'NO_EMAIL', notifications: [] });
    expect((await reception.post(`/api/v1/orders/${order}/notify-patient`)).body.error.code).toBe('NO_EMAIL');
    // resending is for staff who manage reports, not for the bench
    expect((await tech.post(`/api/v1/orders/${order}/notify-patient`)).status).toBe(403);

    const email = 'added.later@example.com';
    expect((await s.owner.patch(`/api/v1/patients/${pid}`, { email })).status).toBe(200);
    const sent = await reception.post(`/api/v1/orders/${order}/notify-patient`);
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ notice: 'SENT', notifications: [expect.objectContaining({ status: 'SENT', to: 'a***@example.com' })] });
    expect((await reception.get(`/api/v1/orders/${order}/patient-notices`)).body).toMatchObject({ released: true, email: 'a***@example.com' });
    expect((await tech.get(`/api/v1/orders/${order}/patient-notices`)).status).toBe(403);
    const first = linkIn(mailsTo(email).at(-1)!.text)!;
    // sending again makes a new link and the old one stops working
    await reception.post(`/api/v1/orders/${order}/notify-patient`);
    const second = linkIn(mailsTo(email).at(-1)!.text)!;
    expect(second).not.toBe(first);
    const patient = new HostClient(t.app, s.lab.host);
    expect((await patient.post('/api/v1/public/results/open', { token: first })).body.error.code).toBe('RESULT_LINK_INVALID');
    expect((await patient.post('/api/v1/public/results/open', { token: second })).status).toBe(200);
    // another lab cannot send for this order
    expect((await other.owner.post(`/api/v1/orders/${order}/notify-patient`)).status).toBe(404);
  });

  it('skips the email when asked, and on amendment sends a new link to the new version', async () => {
    const email = 'amended.patient@example.com';
    const { order, resultId } = await approvedOrder(await newPatient(email), '120');
    const before = mailsTo(email).length;
    const rel = await reviewer.post(`/api/v1/orders/${order}/release`, { allowUnpaid: true, notifyPatient: false });
    expect(rel.body.notice).toBeNull();
    expect(mailsTo(email)).toHaveLength(before);
    await reception.post(`/api/v1/orders/${order}/notify-patient`);
    const oldToken = linkIn(mailsTo(email).at(-1)!.text)!;

    const am = await reviewer.post(`/api/v1/results/${resultId}/amend`, { value: '102', version: 1, reason: 'خطأ في نقل القراءة' });
    expect(am.status).toBe(200);
    expect(am.body.notice).toBe('SENT');
    const mail = mailsTo(email).at(-1)!;
    expect(mail.subject).toContain('نسخة جديدة');
    expect(withoutLinks(mail.text)).not.toMatch(/102|120|خطأ في نقل/);
    const patient = new HostClient(t.app, s.lab.host);
    expect((await patient.post('/api/v1/public/results/open', { token: oldToken })).body.error.code).toBe('RESULT_LINK_INVALID');
    const token = linkIn(mail.text)!;
    const access = await unlock(patient, token, email);
    const rep = (await patient.post('/api/v1/public/results/report', { token, accessToken: access })).body;
    expect(rep.report).toMatchObject({ version: 2, status: 'AMENDED', amendmentReason: 'خطأ في نقل القراءة' });
    expect(rep.results[0]).toMatchObject({ value: '102', status: 'AMENDED' });
  });

  it('opens with the receipt code for patients without email, through a link the lab hands over', async () => {
    const pid = await newPatient(null);
    const { order } = await approvedOrder(pid, '77');
    const first = await s.owner.get(`/api/v1/orders/${order}/access-code`);
    expect(first.body.code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
    expect((await reception.get(`/api/v1/orders/${order}/access-code`)).body.code).toBe(first.body.code); // reprints show the same code
    expect((await other.owner.get(`/api/v1/orders/${order}/access-code`)).status).toBe(404);
    const code = first.body.code as string;

    expect((await reviewer.post(`/api/v1/orders/${order}/release`, { allowUnpaid: true })).body.notice).toBe('NO_EMAIL');
    expect((await tech.post(`/api/v1/orders/${order}/result-link`)).status).toBe(403);
    expect((await other.owner.post(`/api/v1/orders/${order}/result-link`)).status).toBe(404);
    const made = await reception.post(`/api/v1/orders/${order}/result-link`);
    expect(made.status).toBe(200);
    expect(made.body.whatsappTo).toMatch(/^20\d{10}$/);
    expect(made.body.message).toContain(made.body.url);
    // the random link can contain any digits, so the value is looked for in the words around it
    expect(made.body.message.replace(made.body.url, '')).not.toMatch(/77|جلوكوز|glucose/i);
    expect(made.body.message).not.toContain(code);
    expect(made.body.notifications[0]).toMatchObject({ templateKey: 'result_link_manual', channel: 'IN_APP', status: 'SENT', to: null });
    const token = linkIn(made.body.url)!;

    const patient = new HostClient(t.app, s.lab.host);
    expect((await patient.post('/api/v1/public/results/open', { token })).body).toMatchObject({ email: null, receiptCode: true });
    expect((await patient.post('/api/v1/public/results/code', { token })).body.error.code).toBe('NO_EMAIL');
    expect((await patient.post('/api/v1/public/results/verify-receipt', { token, code: 'ZZZZZZZZ' })).body.error.code).toBe('RECEIPT_CODE_INVALID');
    const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`; // as a person types it from paper
    const ok = await patient.post('/api/v1/public/results/verify-receipt', { token, code: typed });
    expect(ok.status).toBe(200);
    const rep = await patient.post('/api/v1/public/results/report', { token, accessToken: ok.body.accessToken });
    expect(rep.body.results[0]).toMatchObject({ value: '77' });

    // a lost receipt: a new code, and the old one no longer opens anything
    const rotated = await reception.post(`/api/v1/orders/${order}/access-code/rotate`);
    expect(rotated.body.code).not.toBe(code);
    expect((await tech.post(`/api/v1/orders/${order}/access-code/rotate`)).status).toBe(403);
    expect((await patient.post('/api/v1/public/results/verify-receipt', { token, code })).body.error.code).toBe('RECEIPT_CODE_INVALID');
    expect((await patient.post('/api/v1/public/results/verify-receipt', { token, code: rotated.body.code })).status).toBe(200);
  });

  it('limits receipt code guesses per link and per order, even across new links', async () => {
    const { order } = await approvedOrder(await newPatient(null));
    await s.owner.get(`/api/v1/orders/${order}/access-code`);
    await reviewer.post(`/api/v1/orders/${order}/release`, { allowUnpaid: true });
    const patient = new HostClient(t.app, s.lab.host);
    const guess = async (token: string) => (await patient.post('/api/v1/public/results/verify-receipt', { token, code: 'ZZZZZZZZ' })).status;
    const one = linkIn((await reception.post(`/api/v1/orders/${order}/result-link`)).body.url)!;
    for (let i = 0; i < 5; i++) expect(await guess(one)).toBe(400);
    expect(await guess(one)).toBe(429);
    const two = linkIn((await reception.post(`/api/v1/orders/${order}/result-link`)).body.url)!;
    for (let i = 0; i < 5; i++) expect(await guess(two)).toBe(400);
    // ten wrong codes for this order today: a third link does not buy more guesses
    const three = linkIn((await reception.post(`/api/v1/orders/${order}/result-link`)).body.url)!;
    expect(await guess(three)).toBe(429);
  });

  it('verifies a printed report by its code: genuine, current or replaced, without results or the full name', async () => {
    const { order, resultId } = await approvedOrder(await newPatient(null), '88');
    await reviewer.post(`/api/v1/orders/${order}/release`, { allowUnpaid: true });
    const v1 = (await s.owner.get(`/api/v1/orders/${order}/report`)).body.report.verificationCode as string;
    const anyone = new HostClient(t.app, s.lab.host);
    const ok = await anyone.get(`/api/v1/public/verify?code=${v1.toLowerCase().replace(/(.{5})/, '$1-')}`);
    expect(ok.body).toMatchObject({
      valid: true, state: 'CURRENT', report: { version: 1, amended: false },
      order: { orderNo: expect.stringMatching(/^ORD-/) }, patient: { initials: 'س. ع. ف.', sex: 'FEMALE', ageYears: expect.any(Number) },
    });
    // no results at all (order numbers and codes are random, so the value is checked by field, not by digits)
    expect(JSON.stringify(ok.body)).not.toMatch(/"value"|"results"|"88"|سلمى|جلوكوز|GLU/);

    await reviewer.post(`/api/v1/results/${resultId}/amend`, { value: '91', version: 1, reason: 'تصحيح القراءة' });
    const v2 = (await s.owner.get(`/api/v1/orders/${order}/report`)).body.report.verificationCode as string;
    expect(v2).not.toBe(v1);
    expect((await anyone.get(`/api/v1/public/verify?code=${v1}`)).body).toMatchObject({ valid: true, state: 'SUPERSEDED', latest: { version: 2 } });
    expect((await anyone.get(`/api/v1/public/verify?code=${v2}`)).body).toMatchObject({ valid: true, state: 'CURRENT', report: { version: 2, amended: true } });
    expect((await anyone.get('/api/v1/public/verify?code=ZZZZZZZZZZ')).body).toMatchObject({ valid: false });
    expect((await anyone.get('/api/v1/public/verify?code=abc')).body).toMatchObject({ valid: false });
    // the code means nothing on another lab's host
    expect((await new HostClient(t.app, other.lab.host).get(`/api/v1/public/verify?code=${v2}`)).body).toMatchObject({ valid: false });
  });
});
