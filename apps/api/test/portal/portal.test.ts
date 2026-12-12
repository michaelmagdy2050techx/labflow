import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';
import { outbox } from '../helpers/registration.js';

const TZ = 'Africa/Cairo';
const labDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + offsetDays * 86_400_000));
const everyDay = (opensAt: string, closesAt: string, extra: Record<string, number> = {}) =>
  [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opensAt, closesAt, ...extra }));
const codeIn = (text: string) => /\n(\d{6})\n/.exec(text)?.[1] ?? null;

describe('online booking and the patient portal', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let bare: SeededLab; // plan without online booking
  let tech: HostClient;
  let reviewer: HostClient;
  let cbc: string;
  let glu: string;
  let hidden: string;
  let pkg: string;
  let zone: string;
  let known: string; // a patient the lab registered earlier with an email
  const tomorrow = labDay(1);
  const inTwoDays = labDay(2);

  const visitor = (lab: SeededLab = s) => new HostClient(t.app, lab.lab.host);
  /** the whole sign-in: ask for a code, read it from the inbox, enter it */
  const signIn = async (email: string, lab: SeededLab = s) => {
    const c = visitor(lab);
    // every test client shares one address: forget the per-address count (tested on its own below)
    const keys = await t.redis.keys('rl:portal-*-ip:*');
    if (keys.length) await t.redis.del(...keys);
    const r = await c.post('/api/v1/portal/auth/code', { email });
    expect(r.status).toBe(200);
    const mail = outbox(t).filter((m) => m.to === email.toLowerCase()).at(-1)!;
    const v = await c.post('/api/v1/portal/auth/verify', { email, verificationId: r.body.verificationId, code: codeIn(mail.text) });
    expect(v.status).toBe(200);
    return { c, me: v.body as { email: string; people: { id: string; fullNameAr: string; relation: string }[] } };
  };
  const addSelf = async (c: HostClient, name = 'منى حسن علي') => {
    const r = await c.post('/api/v1/portal/people', { fullNameAr: name, relation: 'SELF', sex: 'FEMALE', birthDate: '1990-05-01' });
    expect(r.status).toBe(201);
    return r.body.people.find((x: { relation: string }) => x.relation === 'SELF').id as string;
  };
  const bookBranch = (c: HostClient, patientId: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    c.post('/api/v1/portal/bookings', { patientId, type: 'BRANCH_VISIT', branchId: s.branchA, date: tomorrow, time: '10:00', items: [{ testId: cbc }], ...body }, headers);

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    bare = await seedLab(t);
    for (const lab of [s, other]) {
      for (const featureKey of ['module.online_booking', 'module.home_collection']) {
        await t.platformDb.tenantEntitlementOverride.create({ data: { tenantId: lab.lab.id, featureKey, enabled: true, reason: 'test' } });
      }
    }
    tech = (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchA] })).c;
    reviewer = (await staffWith(t, s, { roleKeys: ['AUTHORIZED_REVIEWER'], branchIds: [s.branchA] })).c;
    const serum = (await s.owner.post('/api/v1/catalog/specimen-types', { code: 'SERUM', nameAr: 'سيرم', nameEn: 'Serum' })).body.id;
    cbc = (await s.owner.post('/api/v1/catalog/tests', { code: 'CBC', nameAr: 'صورة دم', nameEn: 'CBC', turnaroundHours: 24, price: '150' })).body.id;
    glu = (await s.owner.post('/api/v1/catalog/tests', {
      code: 'GLU', nameAr: 'سكر صائم', nameEn: 'Fasting glucose', turnaroundHours: 24, price: '50', specimenTypeId: serum, defaultUnit: 'mg/dL', decimals: 0,
      fastingHours: 8, preparationAr: 'صيام 8 ساعات',
    })).body.id;
    hidden = (await s.owner.post('/api/v1/catalog/tests', { code: 'HID', nameAr: 'تحليل داخلي', nameEn: 'Internal', turnaroundHours: 24, price: '70', isOrderableOnline: false })).body.id;
    pkg = (await s.owner.post('/api/v1/catalog/packages', { code: 'checkup', nameAr: 'فحص شامل', nameEn: 'Checkup', price: '180', testIds: [cbc, glu] })).body.id;
    expect((await s.owner.put(`/api/v1/booking/branches/${s.branchA}/hours`, { days: everyDay('08:00', '20:00', { slotMinutes: 60, capacityPerSlot: 1 }) })).status).toBe(200);
    zone = (await s.owner.post('/api/v1/home-collection/zones', {
      branchId: s.branchA, nameAr: 'مدينة نصر', districts: ['الحي السابع'], travelFee: '50', slotMinutes: 60, capacityPerSlot: 2, hours: everyDay('09:00', '13:00'),
    })).body.id;
    known = (await s.owner.post('/api/v1/patients', { fullNameAr: 'كريم سمير', sex: 'MALE', birthDate: '1985-01-01', phone: '01055511122', email: 'Karim.Known@example.com' })).body.id;
  });
  afterAll(() => t.close());

  it('is part of the plan', async () => {
    expect((await visitor(bare).get('/api/v1/public/booking/info')).body.error.code).toBe('FEATURE_NOT_IN_PLAN');
    expect((await visitor(bare).post('/api/v1/portal/auth/code', { email: 'x@example.com' })).body.error.code).toBe('FEATURE_NOT_IN_PLAN');
  });

  it('shows branches, areas, the online catalog with prices and preparation, and free slots without counts', async () => {
    const info = (await visitor().get('/api/v1/public/booking/info')).body;
    expect(info.lab.nameAr).toEqual(expect.any(String));
    // branch B has no hours: patients cannot book it
    expect(info.branches.map((b: { id: string }) => b.id)).toEqual([s.branchA]);
    expect(info.zones).toEqual([expect.objectContaining({ id: zone, travelFee: '50.00', districts: ['الحي السابع'] })]);
    expect(info.policy).toMatchObject({ autoConfirm: false, changeNoticeHours: 2, maxDaysAhead: 30 });

    expect((await s.owner.put(`/api/v1/catalog/tests/${cbc}/branches`, [{ branchId: s.branchA, isAvailable: true, priceOverride: '140' }])).status).toBe(200);
    const cat = (await visitor().get(`/api/v1/public/booking/catalog?branchId=${s.branchA}`)).body;
    const ids = cat.tests.map((x: { id: string }) => x.id);
    expect(ids).toContain(glu);
    expect(ids).not.toContain(hidden);
    expect(cat.tests.find((x: { id: string }) => x.id === glu)).toMatchObject({ price: '50.00', fastingHours: 8, preparationAr: 'صيام 8 ساعات' });
    expect(cat.tests.find((x: { id: string }) => x.id === glu)).not.toHaveProperty('internalCost');
    expect(cat.packages).toEqual([expect.objectContaining({ id: pkg, price: '180.00', fastingHours: 8, tests: expect.arrayContaining(['صورة دم', 'سكر صائم']) })]);

    const day = (await visitor().get(`/api/v1/public/booking/availability?branchId=${s.branchA}&date=${tomorrow}`)).body;
    expect(day.open).toBe(true);
    expect(day.slots[0]).toEqual({ time: '08:00', endTime: '09:00', available: true });
    expect((await visitor().get(`/api/v1/public/booking/availability?branchId=${s.branchA}&date=${labDay(45)}`)).body.error.code).toBe('DATE_TOO_FAR');
    expect((await visitor().get(`/api/v1/public/booking/availability?branchId=${other.branchA}&date=${tomorrow}`)).body.error.code).toBe('BRANCH_INVALID');

    const q = await visitor().post('/api/v1/public/booking/quote', { zoneId: zone, items: [{ packageId: pkg }] });
    expect(q.body).toMatchObject({ subtotal: '180.00', travelFee: '50.00', total: '230.00' });
    expect((await visitor().post('/api/v1/public/booking/quote', { branchId: s.branchA, items: [{ testId: hidden }] })).body.error.code).toBe('ITEM_NOT_ONLINE');
    expect((await visitor().post('/api/v1/public/booking/quote', { branchId: s.branchA, items: [{ packageId: pkg }, { testId: cbc }] })).body.error.code).toBe('DUPLICATE_TEST');
  });

  it('signs in by an emailed code that is limited, single-use and never reveals whether the email is known', async () => {
    const c = visitor();
    const unknown = await c.post('/api/v1/portal/auth/code', { email: 'nobody.here@example.com' });
    expect(unknown.status).toBe(200);
    expect(Object.keys(unknown.body).sort()).toEqual(['expiresInSeconds', 'verificationId']);
    const mail = outbox(t).filter((m) => m.to === 'nobody.here@example.com').at(-1)!;
    expect(mail.text).toMatch(/\n\d{6}\n/);

    // five wrong guesses use the code up
    const id = unknown.body.verificationId;
    for (let i = 0; i < 5; i++) expect((await c.post('/api/v1/portal/auth/verify', { email: 'nobody.here@example.com', verificationId: id, code: '000000' })).body.error.code).toBe('OTP_INVALID');
    expect((await c.post('/api/v1/portal/auth/verify', { email: 'nobody.here@example.com', verificationId: id, code: codeIn(mail.text) })).body.error.code).toBe('OTP_TOO_MANY_ATTEMPTS');
    // three codes per 10 minutes per email
    await c.post('/api/v1/portal/auth/code', { email: 'nobody.here@example.com' });
    await c.post('/api/v1/portal/auth/code', { email: 'nobody.here@example.com' });
    expect((await c.post('/api/v1/portal/auth/code', { email: 'nobody.here@example.com' })).body.error.code).toBe('RATE_LIMITED');

    // a code is for one email only, and works once
    const r = await c.post('/api/v1/portal/auth/code', { email: 'once@example.com' });
    const code = codeIn(outbox(t).filter((m) => m.to === 'once@example.com').at(-1)!.text);
    expect((await c.post('/api/v1/portal/auth/verify', { email: 'other@example.com', verificationId: r.body.verificationId, code })).body.error.code).toBe('OTP_INVALID');
    expect((await c.post('/api/v1/portal/auth/verify', { email: 'once@example.com', verificationId: r.body.verificationId, code })).status).toBe(200);
    expect(c.cookies.get('lf_pt')).toBeTruthy();
    expect((await c.post('/api/v1/portal/auth/verify', { email: 'once@example.com', verificationId: r.body.verificationId, code })).body.error.code).toBe('OTP_INVALID');

    // the lab's existing record with the same email is linked as the patient themself
    const { me } = await signIn('karim.known@EXAMPLE.com');
    expect(me.people).toEqual([expect.objectContaining({ id: known, relation: 'SELF', fullNameAr: 'كريم سمير' })]);

    // sign out ends the session on the server
    expect((await c.get('/api/v1/portal/me')).status).toBe(200);
    const token = c.cookies.get('lf_pt')!;
    await c.post('/api/v1/portal/auth/logout');
    const replay = visitor();
    replay.cookies.set('lf_pt', token);
    expect((await replay.get('/api/v1/portal/me')).body.error.code).toBe('PATIENT_SIGNED_OUT');
  });

  it('keeps patient and staff sessions apart, and each lab apart', async () => {
    const { c } = await signIn('sep@example.com');
    // the owner's staff session is not a patient session
    expect((await s.owner.get('/api/v1/portal/me')).body.error.code).toBe('PATIENT_SIGNED_OUT');
    // a patient session opens nothing on staff routes
    expect((await c.get('/api/v1/appointments')).status).toBe(401);
    // the same session token sent to another lab's host is worthless there
    const stolen = visitor(other);
    stolen.cookies.set('lf_pt', c.cookies.get('lf_pt')!);
    expect((await stolen.get('/api/v1/portal/me')).body.error.code).toBe('PATIENT_SIGNED_OUT');
    // the session rides on a cookie, so every write also needs the CSRF token a third-party page cannot read
    const forged = await request(t.app.getHttpServer())
      .post('/api/v1/portal/people')
      .set('Host', s.lab.host)
      .set('Cookie', `lf_pt=${c.cookies.get('lf_pt')}`)
      .send({ fullNameAr: 'شخص مزيف', relation: 'OTHER', sex: 'MALE', birthDate: '2000-01-01' });
    expect(forged.status).toBe(403);
    expect(forged.body.error.code).toMatch(/^CSRF/);
    // the same email at another lab is another account with nothing linked
    const there = await signIn('karim.known@example.com', other);
    expect(there.me.people).toEqual([]);
  });

  it('books online for self or family, re-prices on the server, and staff confirm it', async () => {
    const { c } = await signIn('mona@example.com');
    const self = await addSelf(c);
    expect((await c.post('/api/v1/portal/people', { fullNameAr: 'منى تانية', relation: 'SELF', sex: 'FEMALE', birthDate: '1990-05-01' })).body.error.code).toBe('SELF_EXISTS');
    expect((await c.post('/api/v1/portal/people', { fullNameAr: 'رقم غلط', relation: 'CHILD', sex: 'MALE', birthDate: '2015-02-02', phone: '12' })).status).toBe(400);
    const kid = (await c.post('/api/v1/portal/people', { fullNameAr: 'يوسف أحمد', relation: 'CHILD', sex: 'MALE', birthDate: '2015-02-02' })).body.people.find((x: { relation: string }) => x.relation === 'CHILD').id;

    // only people in the account
    expect((await bookBranch(c, known)).body.error.code).toBe('PATIENT_INVALID');
    expect((await bookBranch(c, self, { items: [{ testId: hidden }] })).body.error.code).toBe('ITEM_NOT_ONLINE');
    expect((await bookBranch(c, self, { date: labDay(-1) })).body.error.code).toBe('SLOT_PAST');

    const key = { 'Idempotency-Key': 'portal-book-0001' };
    const a = await bookBranch(c, self, { items: [{ testId: cbc }, { testId: glu }], notes: 'هاجي صايمة' }, key);
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ status: 'REQUESTED', source: 'ONLINE', type: 'BRANCH_VISIT', date: tomorrow, time: '10:00', quotedTotal: '190.00', canChange: true });
    expect(a.body.items).toEqual([expect.objectContaining({ testId: cbc, price: '140.00' }), expect.objectContaining({ testId: glu, price: '50.00' })]);
    // a double tap books once
    expect((await bookBranch(c, self, { items: [{ testId: cbc }, { testId: glu }], notes: 'هاجي صايمة' }, key)).body.id).toBe(a.body.id);

    const kidBooking = await bookBranch(c, kid, { time: '11:00' });
    expect(kidBooking.status).toBe(201);
    const mine = (await c.get('/api/v1/portal/bookings')).body.items;
    expect(mine.map((x: { id: string }) => x.id).sort()).toEqual([a.body.id, kidBooking.body.id].sort());

    // the lab sees the request with what was asked for, and confirms it
    const staffView = (await s.owner.get(`/api/v1/appointments/${a.body.id}`)).body;
    expect(staffView).toMatchObject({ status: 'REQUESTED', source: 'ONLINE', quotedTotal: '190.00', requestedItems: [expect.objectContaining({ testId: cbc }), expect.objectContaining({ testId: glu })] });
    expect((await s.owner.post(`/api/v1/appointments/${a.body.id}/confirm`)).body.status).toBe('CONFIRMED');
    expect((await c.get('/api/v1/portal/bookings')).body.items.find((x: { id: string }) => x.id === a.body.id).status).toBe('CONFIRMED');

    // a booking someone else made is invisible and untouchable
    const stranger = await signIn('stranger@example.com');
    expect((await stranger.c.post(`/api/v1/portal/bookings/${a.body.id}/cancel`, {})).body.error.code).toBe('APPOINTMENT_NOT_FOUND');
    expect((await stranger.c.get('/api/v1/portal/bookings')).body.items).toEqual([]);
  });

  it('never oversells the last place when patients book at the same moment', async () => {
    const people = await Promise.all(['race1@example.com', 'race2@example.com', 'race3@example.com', 'race4@example.com'].map(async (e) => {
      const { c } = await signIn(e);
      return { c, id: await addSelf(c, 'مريض سباق') };
    }));
    const results = await Promise.all(people.map((x) => bookBranch(x.c, x.id, { time: '15:00' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status !== 201).every((r) => r.body.error.code === 'SLOT_FULL')).toBe(true);
    const day = (await visitor().get(`/api/v1/public/booking/availability?branchId=${s.branchA}&date=${tomorrow}`)).body;
    expect(day.slots.find((x: { time: string }) => x.time === '15:00').available).toBe(false);
  });

  it("follows the lab's rules: open bookings per account, notice for changes, auto-confirm", async () => {
    const policy = { autoConfirm: true, changeNoticeHours: 48, maxDaysAhead: 30, maxOpenPerAccount: 2, noteAr: 'الدفع في الفرع' };
    expect((await tech.put('/api/v1/booking/online-settings', policy)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await s.owner.put('/api/v1/booking/online-settings', policy)).status).toBe(200);
    expect((await visitor().get('/api/v1/public/booking/info')).body.policy).toMatchObject({ autoConfirm: true, noteAr: 'الدفع في الفرع' });

    const { c } = await signIn('rules@example.com');
    const self = await addSelf(c, 'صاحب القواعد');
    const a = await bookBranch(c, self, { time: '16:00' });
    expect(a.body).toMatchObject({ status: 'CONFIRMED', canChange: false });
    expect((await bookBranch(c, self, { time: '17:00' })).status).toBe(201);
    expect((await bookBranch(c, self, { time: '18:00' })).body.error.code).toBe('TOO_MANY_BOOKINGS');
    // tomorrow is less than 48 hours away
    expect((await c.post(`/api/v1/portal/bookings/${a.body.id}/cancel`, {})).body.error.code).toBe('TOO_LATE_TO_CHANGE');

    await s.owner.put('/api/v1/booking/online-settings', { ...policy, changeNoticeHours: 0 });
    const moved = await c.post(`/api/v1/portal/bookings/${a.body.id}/reschedule`, { date: inTwoDays, time: '09:00' });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ date: inTwoDays, time: '09:00' });
    // the old place is free again, the new one is taken
    const day1 = (await visitor().get(`/api/v1/public/booking/availability?branchId=${s.branchA}&date=${tomorrow}`)).body;
    expect(day1.slots.find((x: { time: string }) => x.time === '16:00').available).toBe(true);
    const cancelled = await c.post(`/api/v1/portal/bookings/${a.body.id}/cancel`, { reason: 'سافرت' });
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'ألغاه المريض: سافرت', canChange: false });
    expect((await c.post(`/api/v1/portal/bookings/${a.body.id}/cancel`, {})).body.error.code).toBe('APPOINTMENT_NOT_OPEN');
    const day2 = (await visitor().get(`/api/v1/public/booking/availability?branchId=${s.branchA}&date=${inTwoDays}`)).body;
    expect(day2.slots.find((x: { time: string }) => x.time === '09:00').available).toBe(true);
    await s.owner.put('/api/v1/booking/online-settings', { autoConfirm: false, changeNoticeHours: 2, maxDaysAhead: 30, maxOpenPerAccount: 5, noteAr: null });
  });

  it('books a home collection with the travel fee, and the dispatcher sees it', async () => {
    const { c } = await signIn('home@example.com');
    const self = await addSelf(c, 'زيارة منزلية');
    const body = { patientId: self, type: 'HOME_COLLECTION', zoneId: zone, date: tomorrow, time: '10:00', items: [{ packageId: pkg }] };
    expect((await c.post('/api/v1/portal/bookings', body)).status).toBe(400); // no address
    const r = await c.post('/api/v1/portal/bookings', { ...body, address: { text: 'شارع مكرم عبيد 12', phone: '01055566677' } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ type: 'HOME_COLLECTION', quotedTotal: '230.00', homeVisit: { status: 'REQUESTED', travelFee: '50.00', zone: { nameAr: 'مدينة نصر' } } });
    const board = (await s.owner.get(`/api/v1/home-collection/visits?date=${tomorrow}`)).body;
    expect(board.items.find((v: { id: string }) => v.id === r.body.id)).toMatchObject({ source: 'ONLINE', status: 'REQUESTED', quotedTotal: '230.00' });
    // the zone needs the home collection module
    expect((await visitor(bare).get('/api/v1/public/booking/info')).status).toBe(403);
  });

  it("shows released results of the account's people only", async () => {
    const { c, me } = await signIn('karim.known@example.com');
    expect((await c.get('/api/v1/portal/results')).body.items).toEqual([]);
    const reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    const o = (await s.owner.post('/api/v1/orders', { patientId: me.people[0]!.id, branchId: s.branchA, items: [{ testId: glu }] })).body.id as string;
    const [sp] = (await reception.post(`/api/v1/orders/${o}/specimens/generate`)).body.specimens;
    await reception.post(`/api/v1/specimens/${sp.id}/collect`);
    await tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA });
    const res = (await tech.get(`/api/v1/orders/${o}/results`)).body.results[0];
    await tech.put(`/api/v1/results/${res.id}`, { value: '92', version: 0 });
    // approved but not released: nothing yet
    await reviewer.post(`/api/v1/results/${res.id}/approve`, { decision: 'APPROVED' });
    expect((await c.get('/api/v1/portal/results')).body.items).toEqual([]);
    expect((await c.get(`/api/v1/portal/results/${o}`)).body.error.code).toBe('REPORT_NOT_FOUND');
    expect((await reviewer.post(`/api/v1/orders/${o}/release`, { allowUnpaid: true })).status).toBe(200);

    const list = (await c.get('/api/v1/portal/results')).body.items;
    expect(list).toEqual([expect.objectContaining({ id: o, complete: true, patient: expect.objectContaining({ fullNameAr: 'كريم سمير' }) })]);
    const report = (await c.get(`/api/v1/portal/results/${o}`)).body;
    expect(report.results[0]).toMatchObject({ value: '92' });
    expect(JSON.stringify(report)).not.toMatch(/enteredBy|approvals|barcode/);

    const stranger = await signIn('stranger@example.com');
    expect((await stranger.c.get(`/api/v1/portal/results/${o}`)).body.error.code).toBe('REPORT_NOT_FOUND');
  });
});
