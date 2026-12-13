import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';
import { outbox } from '../helpers/registration.js';

const TZ = 'Africa/Cairo';
const labDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + offsetDays * 86_400_000));
const everyDay = (opensAt: string, closesAt: string) => [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opensAt, closesAt }));
const codeIn = (text: string) => /\n(\d{6})\n/.exec(text)?.[1] ?? null;

// the patient's pin, and two points on the collector's way: about 3.2 km and 0.9 km from it
const HOME = { latitude: '30.056100', longitude: '31.330100' };
const FAR = { latitude: '30.080000', longitude: '31.310000' };
const NEAR = { latitude: '30.060000', longitude: '31.322000' };

describe('home visit tracking', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient;
  let collector: { c: HostClient; id: string };
  let collector2: { c: HostClient; id: string };
  let patient: string;
  let zone: string;
  let profile: string;
  const tomorrow = labDay(1);
  const email = 'track.family@example.com';
  const days = new Map<string, string>();

  const visitor = (lab: SeededLab = s) => new HostClient(t.app, lab.lab.host);
  const signIn = async (address: string) => {
    const c = visitor();
    await t.redis.del(...(await t.redis.keys('rl:portal-*-ip:*')), `rl:portal-code:${s.lab.id}:${address}`);
    const r = await c.post('/api/v1/portal/auth/code', { email: address });
    const mail = outbox(t).filter((m) => m.to === address).at(-1)!;
    expect((await c.post('/api/v1/portal/auth/verify', { email: address, verificationId: r.body.verificationId, code: codeIn(mail.text) })).status).toBe(200);
    return c;
  };
  /** books a home visit, gives it to the collector, has them accept it and moves it to now */
  const visitNow = async (time: string) => {
    const v = await reception.post('/api/v1/appointments', {
      patientId: patient, type: 'HOME_COLLECTION', zoneId: zone, date: tomorrow, time, address: { text: 'شارع عباس العقاد 12، الدور 3', phone: '01055500088', ...HOME },
    });
    expect(v.status).toBe(201);
    expect((await s.owner.post(`/api/v1/home-collection/visits/${v.body.homeVisit.id}/assign`, { collectorId: profile })).status).toBe(200);
    expect((await collector.c.post(`/api/v1/collector/tasks/${v.body.homeVisit.id}/accept`, {})).status).toBe(200);
    // the day comes: it started a second ago (so it is "today" in the lab even just before midnight)
    const start = new Date(Date.now() - 1000);
    await t.platformDb.appointment.update({ where: { id: v.body.id }, data: { scheduledStart: start, scheduledEnd: new Date(start.getTime() + 3_600_000) } });
    days.set(v.body.id, new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(start));
    return { aptId: v.body.id as string, vid: v.body.homeVisit.id as string };
  };
  const step = (vid: string, name: string, body: Record<string, unknown> = {}, c = collector.c) => c.post(`/api/v1/collector/tasks/${vid}/${name}`, body);
  const ping = (vid: string, at: { latitude: string; longitude: string }, c = collector.c) => c.post(`/api/v1/collector/tasks/${vid}/location`, at);
  /** lets the next ping through without waiting for the minimum gap */
  const age = (vid: string, ms: number) => t.platformDb.homeVisit.update({ where: { id: vid }, data: { trackedAt: new Date(Date.now() - ms) } });
  const boardItem = async (aptId: string) => {
    const b = await s.owner.get(`/api/v1/home-collection/visits?date=${days.get(aptId)}`);
    return b.body.items.find((x: { id: string }) => x.id === aptId);
  };

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    for (const lab of [s, other]) {
      for (const featureKey of ['module.online_booking', 'module.home_collection']) {
        await t.platformDb.tenantEntitlementOverride.create({ data: { tenantId: lab.lab.id, featureKey, enabled: true, reason: 'test' } });
      }
    }
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    collector = await staffWith(t, s, { roleKeys: ['COLLECTOR'], branchIds: [s.branchA] });
    collector2 = await staffWith(t, s, { roleKeys: ['COLLECTOR'], branchIds: [s.branchA] });
    patient = (await s.owner.post('/api/v1/patients', { fullNameAr: 'سامية رؤوف', sex: 'FEMALE', birthDate: '1970-02-02', phone: '01055500088', email })).body.id;
    zone = (await s.owner.post('/api/v1/home-collection/zones', {
      branchId: s.branchA, nameAr: 'مدينة نصر', districts: ['الحي السابع'], travelFee: '50', slotMinutes: 60, capacityPerSlot: 3, hours: everyDay('09:00', '13:00'),
    })).body.id;
    profile = (await s.owner.post('/api/v1/home-collection/collectors', { userId: collector.id, zoneIds: [zone], maxVisitsPerDay: 5 })).body.id;
    await s.owner.post('/api/v1/home-collection/collectors', { userId: collector2.id, zoneIds: [zone], maxVisitsPerDay: 5 });
  });
  afterAll(() => t.close());

  let visit: { aptId: string; vid: string };
  it('takes the collector position only while they are on the way, at most every few seconds', async () => {
    visit = await visitNow('10:00');
    const { vid, aptId } = visit;
    // accepted, not yet on the way: nothing is kept
    expect((await ping(vid, FAR)).body).toEqual({ saved: false, sharing: false });
    // another collector's visit, or bad numbers
    expect((await ping(vid, FAR, collector2.c)).body.error.code).toBe('VISIT_NOT_FOUND');
    expect((await ping(vid, { latitude: '95', longitude: '31.3' })).status).toBe(400);
    expect((await reception.post(`/api/v1/collector/tasks/${vid}/location`, FAR)).body.error.code).toBe('NOT_A_COLLECTOR');

    expect((await step(vid, 'start', FAR)).body.homeVisit.status).toBe('EN_ROUTE');
    const live = (await boardItem(aptId)).homeVisit.live;
    expect(live).toMatchObject({ late: false, position: { latitude: '30.08', longitude: '31.31' } });
    expect(live.position.distanceKm).toBeGreaterThan(3);
    expect(live.position.distanceKm).toBeLessThan(3.5);
    // too soon after the last one: acknowledged, dropped
    expect((await ping(vid, NEAR)).body).toEqual({ saved: false, sharing: true });
    await age(vid, 20_000);
    expect((await ping(vid, NEAR)).body).toEqual({ saved: true, sharing: true });
    const nearer = (await boardItem(aptId)).homeVisit.live.position;
    expect(nearer.distanceKm).toBeLessThan(1.2);
    expect((await t.platformDb.collectorProfile.findUniqueOrThrow({ where: { id: profile } })).lastLatitude?.toString()).toBe('30.06');
    // a position older than 15 minutes is not shown as where they are now
    await age(vid, 16 * 60_000);
    expect((await boardItem(aptId)).homeVisit.live.position).toBeNull();
    await age(vid, 0);
  });

  let link: { url: string; token: string };
  it('gives the dispatcher a link for the patient, with nothing medical in the message', async () => {
    const { vid } = visit;
    expect((await collector.c.post(`/api/v1/home-collection/visits/${vid}/track-link`, {})).body.error.code).toBe('PERMISSION_DENIED');
    const r = await s.owner.post(`/api/v1/home-collection/visits/${vid}/track-link`, {});
    expect(r.status).toBe(200);
    expect(r.body.url).toMatch(new RegExp(`^https?://${s.lab.host.replace(/\./g, '\\.')}(:\\d+)?/track#t=${vid}\\.[A-Za-z0-9_-]{43}$`));
    expect(r.body.whatsappTo).toBe('201055500088');
    expect(r.body.message).toContain(r.body.url);
    expect(r.body.message).not.toMatch(/عباس|سامية|تحليل|CBC/);
    expect(new Date(r.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 24 * 3600_000);
    link = { url: r.body.url, token: r.body.url.split('#t=')[1] };
    const log = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'home_visit.track_link', entityId: vid } });
    expect(log).not.toBeNull();
  });

  it('shows the patient the progress and a rounded distance, never the exact spot or the address', async () => {
    const r = await visitor().post('/api/v1/public/track', { token: link.token });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'EN_ROUTE', late: false, time: expect.any(String), collector: expect.any(String), steps: { enRouteAt: expect.any(String) } });
    expect(r.body.away.km % 0.5).toBe(0);
    expect(r.body.away.km).toBeGreaterThanOrEqual(0.5);
    const raw = JSON.stringify(r.body);
    expect(raw).not.toMatch(/30\.06|31\.32|عباس|01055500088|latitude|longitude|addressText/);
    // opening it again and again is recorded once
    await visitor().post('/api/v1/public/track', { token: link.token });
    expect(await t.platformDb.auditLog.count({ where: { tenantId: s.lab.id, action: 'home_visit.track_view', entityId: visit.vid } })).toBe(1);
  });

  it('refuses a wrong, replaced, expired or other-lab link the same way', async () => {
    const bad = async (token: string, lab: SeededLab = s) => (await visitor(lab).post('/api/v1/public/track', { token })).body.error?.code;
    expect(await bad('nonsense')).toBe('TRACK_LINK_INVALID');
    expect(await bad(`${visit.vid}.${'A'.repeat(43)}`)).toBe('TRACK_LINK_INVALID');
    expect(await bad(link.token, other)).toBe('TRACK_LINK_INVALID');
    // a new link stops the old one
    const fresh = (await s.owner.post(`/api/v1/home-collection/visits/${visit.vid}/track-link`, {})).body.url.split('#t=')[1];
    expect(await bad(link.token)).toBe('TRACK_LINK_INVALID');
    expect((await visitor().post('/api/v1/public/track', { token: fresh })).status).toBe(200);
    await t.platformDb.homeVisit.update({ where: { id: visit.vid }, data: { trackTokenExpiresAt: new Date(Date.now() - 1000) } });
    expect(await bad(fresh)).toBe('TRACK_LINK_INVALID');
    link.token = (await s.owner.post(`/api/v1/home-collection/visits/${visit.vid}/track-link`, {})).body.url.split('#t=')[1];
  });

  it('shows the same view in the patient portal, only for the account own people', async () => {
    const c = await signIn(email);
    const reqs = (await s.owner.get('/api/v1/portal-links?status=PENDING')).body.items.filter((x: { account: { email: string } }) => x.account.email === email);
    for (const q of reqs) expect((await s.owner.post(`/api/v1/portal-links/${q.id}/approve`, { relation: 'SELF' })).status).toBe(200);
    const r = await c.get(`/api/v1/portal/bookings/${visit.aptId}/track`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'EN_ROUTE', away: { km: expect.any(Number) } });
    expect(JSON.stringify(r.body)).not.toMatch(/latitude|longitude|عباس/);
    const stranger = await signIn('stranger.track@example.com');
    expect((await stranger.get(`/api/v1/portal/bookings/${visit.aptId}/track`)).status).toBe(404);
    expect((await c.get(`/api/v1/portal/bookings/${visit.aptId}/track`)).status).toBe(200);
  });

  it('stops sharing once the collector arrives', async () => {
    expect((await step(visit.vid, 'arrive')).body.homeVisit).toMatchObject({ status: 'ARRIVED', live: { position: null } });
    const hv = await t.platformDb.homeVisit.findUniqueOrThrow({ where: { id: visit.vid } });
    expect([hv.trackLatitude, hv.trackLongitude, hv.trackedAt]).toEqual([null, null, null]);
    expect((await ping(visit.vid, NEAR)).body).toEqual({ saved: false, sharing: false });
    const r = await visitor().post('/api/v1/public/track', { token: link.token });
    expect(r.body).toMatchObject({ status: 'ARRIVED', away: null, steps: { arrivedAt: expect.any(String) } });
  });

  it('marks a visit late once its window passes, clears the position when it fails, and closes the link', async () => {
    const v = await visitNow('11:00');
    expect((await step(v.vid, 'start', FAR)).status).toBe(200);
    await t.platformDb.appointment.update({ where: { id: v.aptId }, data: { scheduledStart: new Date(Date.now() - 2000), scheduledEnd: new Date(Date.now() - 1000) } });
    expect((await boardItem(v.aptId)).homeVisit.live).toMatchObject({ late: true, position: { latitude: '30.08' } });
    const token = (await s.owner.post(`/api/v1/home-collection/visits/${v.vid}/track-link`, {})).body.url.split('#t=')[1];
    expect((await visitor().post('/api/v1/public/track', { token })).body.late).toBe(true);
    expect((await step(v.vid, 'fail', { reason: 'العنوان مش واضح' })).body.homeVisit.status).toBe('FAILED');
    const hv = await t.platformDb.homeVisit.findUniqueOrThrow({ where: { id: v.vid } });
    expect(hv.trackedAt).toBeNull();
    expect((await s.owner.post(`/api/v1/home-collection/visits/${v.vid}/track-link`, {})).body.error.code).toBe('VISIT_CLOSED');
    // the patient's page says it failed, without the reason
    const r = await visitor().post('/api/v1/public/track', { token });
    expect(r.body).toMatchObject({ status: 'FAILED', late: false, collector: null });
    expect(JSON.stringify(r.body)).not.toContain('العنوان');
  });

  it('cannot be used by another lab, and needs the home collection module', async () => {
    expect((await other.owner.post(`/api/v1/home-collection/visits/${visit.vid}/track-link`, {})).body.error.code).toBe('VISIT_NOT_FOUND');
    await t.platformDb.tenantEntitlementOverride.updateMany({ where: { tenantId: s.lab.id, featureKey: 'module.home_collection' }, data: { enabled: false } });
    await t.redis.del(`t:${s.lab.id}:entitlements`);
    try {
      expect((await visitor().post('/api/v1/public/track', { token: link.token })).body.error.code).toBe('FEATURE_NOT_IN_PLAN');
    } finally {
      await t.platformDb.tenantEntitlementOverride.updateMany({ where: { tenantId: s.lab.id, featureKey: 'module.home_collection' }, data: { enabled: true } });
      await t.redis.del(`t:${s.lab.id}:entitlements`);
    }
  });
});
