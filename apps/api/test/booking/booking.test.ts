import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

const TZ = 'Africa/Cairo';
const labDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + offsetDays * 86_400_000));
const everyDay = (opensAt: string, closesAt: string, extra: Record<string, number> = {}) =>
  [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opensAt, closesAt, ...extra }));

describe('booking: hours, capacity, appointments and home collection', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let bare: SeededLab; // plan without home collection
  let reception: HostClient; // RECEPTIONIST of branch A
  let receptionB: HostClient; // RECEPTIONIST of branch B only
  let collector: { c: HostClient; id: string };
  let collector2: { c: HostClient; id: string };
  let patient: string;
  let testId: string;
  let zone: string;
  let profile: string;
  let profile2: string;
  const tomorrow = labDay(1);

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    bare = await seedLab(t);
    for (const lab of [s, other]) {
      await t.platformDb.tenantEntitlementOverride.create({ data: { tenantId: lab.lab.id, featureKey: 'module.home_collection', enabled: true, reason: 'test' } });
    }
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    receptionB = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchB] })).c;
    collector = await staffWith(t, s, { roleKeys: ['COLLECTOR'], branchIds: [s.branchA] });
    collector2 = await staffWith(t, s, { roleKeys: ['COLLECTOR'], branchIds: [s.branchA] });
    patient = (await s.owner.post('/api/v1/patients', { fullNameAr: 'مريض الحجز', phone: '01055500077' })).body.id;
    testId = (await s.owner.post('/api/v1/catalog/tests', { code: 'CBC', nameAr: 'صورة دم', nameEn: 'CBC', turnaroundHours: 24, price: '150' })).body.id;
  });
  afterAll(() => t.close());

  const slots = async (q: string, c: HostClient = reception) => (await c.get(`/api/v1/appointments/availability?${q}`)).body;
  const book = (body: Record<string, unknown>, c: HostClient = reception) =>
    c.post('/api/v1/appointments', { patientId: patient, type: 'BRANCH_VISIT', branchId: s.branchA, date: tomorrow, ...body });

  it('lets the lab set hours, slot length and places per slot for each branch', async () => {
    expect((await reception.put(`/api/v1/booking/branches/${s.branchA}/hours`, { days: [] })).body.error.code).toBe('PERMISSION_DENIED');
    const bad = await s.owner.put(`/api/v1/booking/branches/${s.branchA}/hours`, { days: [{ weekday: 1, opensAt: '14:00', closesAt: '09:00', slotMinutes: 30, capacityPerSlot: 2 }] });
    expect(bad.status).toBe(400);
    const dup = await s.owner.put(`/api/v1/booking/branches/${s.branchA}/hours`, { days: [...everyDay('08:00', '12:00', { slotMinutes: 30, capacityPerSlot: 2 }), { weekday: 0, opensAt: '08:00', closesAt: '09:00', slotMinutes: 30, capacityPerSlot: 1 }] });
    expect(dup.status).toBe(400);
    const ok = await s.owner.put(`/api/v1/booking/branches/${s.branchA}/hours`, { days: everyDay('08:00', '12:00', { slotMinutes: 30, capacityPerSlot: 2 }) });
    expect(ok.status).toBe(200);
    expect((await reception.get(`/api/v1/booking/branches/${s.branchA}/hours`)).body.days).toHaveLength(7);
    // the DB refuses nonsense even if the API is bypassed
    await expect(t.platformDb.branchWorkingHours.updateMany({ where: { branchId: s.branchA }, data: { opensAt: '25:00' } })).rejects.toThrow();

    const day = await slots(`branchId=${s.branchA}&date=${tomorrow}`);
    expect(day.open).toBe(true);
    expect(day.slots.map((x: { time: string }) => x.time)).toEqual(['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
    expect(day.slots[0]).toMatchObject({ endTime: '08:30', capacity: 2, booked: 0, left: 2, past: false });
    // 08:00 Cairo is 05:00 or 06:00 UTC depending on daylight saving, never 08:00 UTC
    expect(new Date(day.slots[0].start).getUTCHours()).toBeLessThan(8);
    // branch B has no hours
    expect((await slots(`branchId=${s.branchB}&date=${tomorrow}`, s.owner)).open).toBe(false);
  });

  it('books a slot and never oversells it, even when many book the last places at once', async () => {
    const a = await book({ time: '09:00', notes: 'صايم' });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ status: 'CONFIRMED', type: 'BRANCH_VISIT', source: 'PHONE', date: tomorrow, time: '09:00', endTime: '09:30' });
    expect(a.body.appointmentNo).toMatch(/^APT-\d{4}-00001$/);
    expect(a.body).not.toHaveProperty('capacityKey');
    expect((await book({ time: '09:15' })).body.error.code).toBe('SLOT_INVALID');
    expect((await book({ time: '09:00', date: labDay(-1) })).body.error.code).toBe('SLOT_PAST');
    expect((await book({ time: '09:00', branchId: s.branchB })).body.error.code).toBe('OUT_OF_SCOPE');

    // 10:00 has 2 places: 8 people try at the same moment
    const results = await Promise.all(Array.from({ length: 8 }, () => book({ time: '10:00' }, s.owner)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'SLOT_FULL')).toBe(true);
    const usage = await t.platformDb.capacityUsage.findMany({ where: { tenantId: s.lab.id, resourceKey: `branch:${s.branchA}` } });
    expect(usage.map((u) => u.booked).sort()).toEqual([1, 2]);
    expect((await slots(`branchId=${s.branchA}&date=${tomorrow}`)).slots.find((x: { time: string }) => x.time === '10:00')).toMatchObject({ booked: 2, left: 0 });
  });

  it('reschedules, cancels and frees the place; a closed day takes no bookings', async () => {
    const a = (await book({ time: '11:00' })).body;
    expect((await reception.post(`/api/v1/appointments/${a.id}/reschedule`, { date: tomorrow, time: '10:00' })).body.error.code).toBe('SLOT_FULL');
    const moved = await reception.post(`/api/v1/appointments/${a.id}/reschedule`, { date: tomorrow, time: '11:30' });
    expect(moved.status).toBe(200);
    expect(moved.body.time).toBe('11:30');
    const day = await slots(`branchId=${s.branchA}&date=${tomorrow}`);
    expect(day.slots.find((x: { time: string }) => x.time === '11:00').booked).toBe(0);
    expect(day.slots.find((x: { time: string }) => x.time === '11:30').booked).toBe(1);
    expect((await reception.post(`/api/v1/appointments/${a.id}/cancel`, { reason: 'x' })).status).toBe(400);
    expect((await reception.post(`/api/v1/appointments/${a.id}/cancel`, { reason: 'المريض اعتذر' })).body.status).toBe('CANCELLED');
    expect((await reception.post(`/api/v1/appointments/${a.id}/cancel`, { reason: 'تاني مرة' })).body.error.code).toBe('APPOINTMENT_NOT_OPEN');
    expect((await slots(`branchId=${s.branchA}&date=${tomorrow}`)).slots.find((x: { time: string }) => x.time === '11:30').booked).toBe(0);
    // check-in is on the day itself
    const b = (await book({ time: '11:00' })).body;
    expect((await reception.post(`/api/v1/appointments/${b.id}/check-in`)).body.error.code).toBe('NOT_TODAY');
    expect((await reception.post(`/api/v1/appointments/${b.id}/no-show`)).body.error.code).toBe('NOT_YET');

    const dayAfter = labDay(2);
    const closed = await s.owner.post(`/api/v1/booking/branches/${s.branchA}/closures`, { date: dayAfter, reasonAr: 'إجازة رسمية' });
    expect(closed.status).toBe(201);
    expect(closed.body.affected).toBe(0);
    expect((await s.owner.post(`/api/v1/booking/branches/${s.branchA}/closures`, { date: dayAfter })).body.error.code).toBe('CLOSURE_EXISTS');
    expect(await slots(`branchId=${s.branchA}&date=${dayAfter}`)).toMatchObject({ open: false, reason: 'الفرع مقفول: إجازة رسمية' });
    expect((await book({ date: dayAfter, time: '09:00' })).body.error.code).toBe('DAY_CLOSED');
    // closing a day that has bookings tells how many patients to call
    expect((await s.owner.post(`/api/v1/booking/branches/${s.branchA}/closures`, { date: tomorrow })).body.affected).toBe(4);
    await s.owner.delete(`/api/v1/booking/branches/${s.branchA}/closures/${(await s.owner.get(`/api/v1/booking/branches/${s.branchA}/hours`)).body.closures[0].id}`);
    expect((await slots(`branchId=${s.branchA}&date=${tomorrow}`)).open).toBe(true);
  });

  it('checks in on the day and registers the order from the booking', async () => {
    const a = (await book({ time: '08:30' })).body;
    // time passes: the booking is now today
    const start = new Date(Date.now() + 60_000);
    await t.platformDb.appointment.update({ where: { id: a.id }, data: { scheduledStart: start, scheduledEnd: new Date(start.getTime() + 1_800_000) } });
    const ci = await reception.post(`/api/v1/appointments/${a.id}/check-in`);
    expect(ci.status).toBe(200);
    expect(ci.body.status).toBe('CHECKED_IN');
    const other = (await s.owner.post('/api/v1/patients', { fullNameAr: 'مريض تاني' })).body.id;
    const order = (patientId: string, extra: Record<string, unknown> = {}) =>
      reception.post('/api/v1/orders', { patientId, branchId: s.branchA, items: [{ testId }], appointmentId: a.id, ...extra });
    expect((await order(other)).body.error.code).toBe('APPOINTMENT_INVALID');
    const o = await order(patient, { expectedTotal: '150.00' });
    expect(o.status).toBe(201);
    expect(o.body).toMatchObject({ total: '150.00', source: 'PHONE', appointment: { id: a.id, appointmentNo: a.appointmentNo } });
    expect((await reception.get(`/api/v1/appointments/${a.id}`)).body).toMatchObject({ status: 'COMPLETED', order: { orderNo: o.body.orderNo } });
    expect((await order(patient)).body.error.code).toBe('APPOINTMENT_HAS_ORDER');
  });

  it('is limited to the branches the staff member works in', async () => {
    const list = await receptionB.get(`/api/v1/appointments?date=${tomorrow}`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(0);
    expect((await receptionB.get(`/api/v1/appointments?date=${tomorrow}&branchId=${s.branchA}`)).body.error.code).toBe('OUT_OF_SCOPE');
    const mine = await reception.get(`/api/v1/appointments?date=${tomorrow}`);
    expect(mine.body.items.length).toBeGreaterThanOrEqual(4);
    expect(mine.body.counts.CANCELLED).toBe(1);
    const id = mine.body.items[0].id;
    expect((await receptionB.get(`/api/v1/appointments/${id}`)).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await receptionB.post(`/api/v1/appointments/${id}/cancel`, { reason: 'مش بتاعي' })).body.error.code).toBe('OUT_OF_SCOPE');
  });

  it('home collection is part of the plan', async () => {
    expect((await bare.owner.get('/api/v1/home-collection/zones')).body.error.code).toBe('FEATURE_NOT_IN_PLAN');
    const r = await bare.owner.post('/api/v1/appointments', { patientId: patient, type: 'HOME_COLLECTION', zoneId: patient, date: tomorrow, time: '09:00', address: { text: 'شارع التحرير 5', phone: '01055500077' } });
    expect(r.body.error.code).toBe('FEATURE_NOT_IN_PLAN');
    expect((await bare.owner.get('/api/v1/me/context')).body.modules).not.toContain('module.home_collection');
    expect((await s.owner.get('/api/v1/me/context')).body.collector).toBe(false);
  });

  it('sets up zones and collectors', async () => {
    const body = {
      branchId: s.branchA, nameAr: 'مدينة نصر', districts: ['الحي السابع', 'الحي الثامن'], travelFee: '50', slotMinutes: 60, capacityPerSlot: 2,
      hours: everyDay('09:00', '13:00'),
    };
    expect((await reception.post('/api/v1/home-collection/zones', body)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await s.owner.post('/api/v1/home-collection/zones', { ...body, travelFee: '-1' })).status).toBe(400);
    const z = await s.owner.post('/api/v1/home-collection/zones', body);
    expect(z.status).toBe(201);
    expect(z.body).toMatchObject({ nameAr: 'مدينة نصر', nameEn: 'مدينة نصر', travelFee: '50.00', districts: ['الحي السابع', 'الحي الثامن'], collectors: 0 });
    zone = z.body.id;
    // reception sees zones to book them
    expect((await reception.get('/api/v1/home-collection/zones')).body.items.map((x: { id: string }) => x.id)).toEqual([zone]);
    expect((await receptionB.get('/api/v1/home-collection/zones')).body.items).toHaveLength(0);

    const cands = (await s.owner.get('/api/v1/home-collection/collectors/candidates')).body.items.map((u: { id: string }) => u.id);
    expect(cands).toContain(collector.id);
    const c1 = await s.owner.post('/api/v1/home-collection/collectors', { userId: collector.id, zoneIds: [zone], maxVisitsPerDay: 1, vehicleType: 'موتوسيكل' });
    expect(c1.status).toBe(201);
    profile = c1.body.id;
    expect((await s.owner.post('/api/v1/home-collection/collectors', { userId: collector.id, zoneIds: [zone], maxVisitsPerDay: 1 })).body.error.code).toBe('COLLECTOR_EXISTS');
    expect((await collector.c.get('/api/v1/me/context')).body.collector).toBe(true);
    profile2 = (await s.owner.post('/api/v1/home-collection/collectors', { userId: collector2.id, zoneIds: [zone], maxVisitsPerDay: 5 })).body.id;
    // a zone of another lab cannot be used
    const foreign = (await other.owner.post('/api/v1/home-collection/zones', { ...body, branchId: other.branchA })).body.id;
    expect((await s.owner.post('/api/v1/home-collection/collectors', { userId: collector.id, zoneIds: [foreign], maxVisitsPerDay: 1 })).body.error.code).toMatch(/ZONE_INVALID|COLLECTOR_EXISTS/);
    expect((await s.owner.put(`/api/v1/home-collection/collectors/${profile2}`, { zoneIds: [foreign], maxVisitsPerDay: 5, isAvailable: true })).body.error.code).toBe('ZONE_INVALID');
  });

  let visitApt: { id: string; homeVisit: { id: string } };
  it('books a home visit in a zone slot and dispatches it to a collector', async () => {
    const home = (body: Record<string, unknown> = {}) =>
      reception.post('/api/v1/appointments', { patientId: patient, type: 'HOME_COLLECTION', zoneId: zone, date: tomorrow, time: '10:00', address: { text: 'شارع عباس العقاد 12، الدور 3', phone: '01055500077' }, ...body });
    expect((await home({ address: undefined })).status).toBe(400);
    expect((await home({ address: { text: 'شارع', phone: '123' } })).status).toBe(400);
    const v = await home();
    expect(v.status).toBe(201);
    expect(v.body).toMatchObject({ type: 'HOME_COLLECTION', branchId: s.branchA, time: '10:00', endTime: '11:00', homeVisit: { status: 'REQUESTED', travelFee: '50.00', contactPhone: '+201055500077' } });
    expect(v.body.homeVisit.visitNo).toMatch(/^HV-\d{4}-00001$/);
    visitApt = v.body;
    const second = (await home()).body;
    expect((await home()).body.error.code).toBe('SLOT_FULL');

    const board = await s.owner.get(`/api/v1/home-collection/visits?date=${tomorrow}`);
    expect(board.body.items).toHaveLength(2);
    expect(board.body.counts.REQUESTED).toBe(2);
    expect(board.body.collectors.map((c: { id: string }) => c.id).sort()).toEqual([profile, profile2].sort());
    expect((await receptionB.get(`/api/v1/home-collection/visits?date=${tomorrow}`)).body.items).toHaveLength(0);

    const assign = (vid: string, collectorId: string) => s.owner.post(`/api/v1/home-collection/visits/${vid}/assign`, { collectorId });
    expect((await assign(visitApt.homeVisit.id, profile)).body.homeVisit).toMatchObject({ status: 'ASSIGNED', collector: { id: profile } });
    // the collector takes one visit a day, and cannot be in two places in the same slot
    expect((await assign(second.homeVisit.id, profile)).body.error.code).toMatch(/SLOT_FULL|COLLECTOR_BUSY/);
    expect((await assign(second.homeVisit.id, profile2)).status).toBe(200);
    const board2 = await s.owner.get(`/api/v1/home-collection/visits?date=${tomorrow}`);
    expect(Object.fromEntries(board2.body.collectors.map((c: { id: string; visitsToday: number }) => [c.id, c.visitsToday]))).toEqual({ [profile]: 1, [profile2]: 1 });
    // dispatcher cancels the second one: zone slot and collector day are freed
    expect((await s.owner.post(`/api/v1/home-collection/visits/${second.homeVisit.id}/cancel`, { reason: 'المريض هيروح الفرع' })).body.homeVisit.status).toBe('CANCELLED');
    const after = await s.owner.get(`/api/v1/home-collection/visits?date=${tomorrow}`);
    expect(after.body.collectors.find((c: { id: string }) => c.id === profile2).visitsToday).toBe(0);
    expect((await slots(`zoneId=${zone}&date=${tomorrow}`)).slots.find((x: { time: string }) => x.time === '10:00')).toMatchObject({ booked: 1, left: 1 });
  });

  it('walks the collector through the visit and bills the travel fee with the order', async () => {
    const vid = visitApt.homeVisit.id;
    const step = (c: HostClient, name: string, body: Record<string, unknown> = {}) => c.post(`/api/v1/collector/tasks/${vid}/${name}`, body);
    // only the assigned collector sees and moves it
    expect((await collector2.c.get(`/api/v1/collector/tasks?date=${tomorrow}`)).body.items).toHaveLength(0);
    expect((await step(collector2.c, 'accept')).body.error.code).toBe('VISIT_NOT_FOUND');
    expect((await reception.get('/api/v1/collector/tasks')).body.error.code).toBe('NOT_A_COLLECTOR');
    const tasks = await collector.c.get(`/api/v1/collector/tasks?date=${tomorrow}`);
    expect(tasks.body.items.map((x: { id: string }) => x.id)).toEqual([visitApt.id]);
    expect(tasks.body.items[0].homeVisit.addressText).toContain('عباس العقاد');

    expect((await step(collector.c, 'fly')).status).toBe(404);
    expect((await step(collector.c, 'arrive')).body.error.code).toBe('VISIT_STEP_INVALID');
    expect((await step(collector.c, 'accept')).body.homeVisit.status).toBe('ACCEPTED');
    expect((await step(collector.c, 'start')).body.error.code).toBe('NOT_TODAY');
    // the day comes
    const start = new Date(Date.now() + 60_000);
    await t.platformDb.appointment.update({ where: { id: visitApt.id }, data: { scheduledStart: start, scheduledEnd: new Date(start.getTime() + 3_600_000) } });
    expect((await step(collector.c, 'start', { latitude: '30.0561', longitude: '31.3301' })).body.homeVisit.status).toBe('EN_ROUTE');
    expect((await step(collector.c, 'arrive')).body.homeVisit.status).toBe('ARRIVED');
    // reception cannot register the order before the sample is taken
    const order = (extra: Record<string, unknown> = {}) => reception.post('/api/v1/orders', { patientId: patient, branchId: s.branchA, items: [{ testId }], appointmentId: visitApt.id, ...extra });
    expect((await order()).body.error.code).toBe('APPOINTMENT_NOT_OPEN');
    // and the dispatcher can no longer cancel it once the collector is on the way
    expect((await s.owner.post(`/api/v1/home-collection/visits/${vid}/cancel`, { reason: 'إلغاء' })).body.error.code).toBe('VISIT_STARTED');
    const col = await step(collector.c, 'collect');
    expect(col.body).toMatchObject({ status: 'CHECKED_IN', homeVisit: { status: 'COLLECTED' } });
    expect((await step(collector.c, 'deliver')).body.homeVisit.status).toBe('DELIVERED_TO_LAB');

    const q = await reception.post('/api/v1/orders/quote', { patientId: patient, branchId: s.branchA, items: [{ testId }], appointmentId: visitApt.id });
    expect(q.body).toMatchObject({ travelFee: '50.00', total: '200.00' });
    const o = await order({ expectedTotal: '200.00' });
    expect(o.status).toBe(201);
    expect(o.body).toMatchObject({ subtotal: '200.00', total: '200.00', invoice: { total: '200.00', balanceDue: '200.00' } });
    const lines = await t.platformDb.invoiceLine.findMany({ where: { invoiceId: o.body.invoice.id }, orderBy: { description: 'asc' } });
    expect(lines.map((l) => [l.description, l.lineTotal.toString()])).toContainEqual(['رسوم الزيارة المنزلية', '50']);

    const ev = await s.owner.get(`/api/v1/home-collection/visits/${vid}/events`);
    expect(ev.body.items.map((e: { status: string }) => e.status)).toEqual(['REQUESTED', 'ASSIGNED', 'ACCEPTED', 'EN_ROUTE', 'ARRIVED', 'COLLECTED', 'DELIVERED_TO_LAB']);
    const prof = await t.platformDb.collectorProfile.findUniqueOrThrow({ where: { id: profile } });
    expect(prof.lastLatitude?.toString()).toBe('30.0561');
    expect((await reception.get(`/api/v1/appointments/${visitApt.id}`)).body.status).toBe('COMPLETED');
  });

  it('records a failed visit with its reason', async () => {
    const v = (await reception.post('/api/v1/appointments', { patientId: patient, type: 'HOME_COLLECTION', zoneId: zone, date: tomorrow, time: '11:00', address: { text: 'شارع مكرم عبيد 3', phone: '01055500077' } })).body;
    await s.owner.post(`/api/v1/home-collection/visits/${v.homeVisit.id}/assign`, { collectorId: profile2 });
    const step = (name: string, body: Record<string, unknown> = {}) => collector2.c.post(`/api/v1/collector/tasks/${v.homeVisit.id}/${name}`, body);
    expect((await step('decline')).body.error.code).toBe('VALIDATION_FAILED');
    expect((await step('decline', { reason: 'العربية عطلانة' })).body.homeVisit).toMatchObject({ status: 'REQUESTED', collector: null });
    await s.owner.post(`/api/v1/home-collection/visits/${v.homeVisit.id}/assign`, { collectorId: profile2 });
    await step('accept');
    const f = await step('fail', { reason: 'المريض مش موجود في العنوان' });
    expect(f.body).toMatchObject({ status: 'NO_SHOW', homeVisit: { status: 'FAILED', failureReason: 'المريض مش موجود في العنوان' } });
  });

  it("never shows or changes another lab's bookings", async () => {
    expect((await other.owner.get(`/api/v1/appointments/${visitApt.id}`)).status).toBe(404);
    expect((await other.owner.post(`/api/v1/appointments/${visitApt.id}/cancel`, { reason: 'تجربة اختراق' })).status).toBe(404);
    expect((await other.owner.post(`/api/v1/home-collection/visits/${visitApt.homeVisit.id}/assign`, { collectorId: profile })).status).toBe(404);
    expect((await other.owner.get(`/api/v1/appointments/availability?zoneId=${zone}&date=${tomorrow}`)).body.error.code).toBe('ZONE_INVALID');
    expect((await other.owner.get(`/api/v1/appointments?date=${tomorrow}`)).body.items).toHaveLength(0);
    expect((await other.owner.get('/api/v1/home-collection/collectors')).body.items).toHaveLength(0);
    // other lab's capacity counters are separate
    const usage = await t.platformDb.capacityUsage.count({ where: { tenantId: other.lab.id } });
    expect(usage).toBe(0);
  });
});
