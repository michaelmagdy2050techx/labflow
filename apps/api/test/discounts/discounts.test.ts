import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

const TZ = 'Africa/Cairo';
const labDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + offsetDays * 86_400_000));
const cents = (items: { discount: string }[]) => items.reduce((s, i) => s + Math.round(Number(i.discount) * 100), 0);

describe('discounts: ready-made discounts, promo codes and the discount log', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient; // RECEPTION, branch A
  let manager: HostClient; // BRANCH_MANAGER, branch A: catalog.discounts in branch A only
  let accountant: HostClient; // ACCOUNTANT: catalog.discounts and finance.view on every branch
  let glu: string; // 80
  let chol: string; // 60
  let tsh: string; // 150
  let pkg: string; // 110 (chol + tg)
  let p1: string;
  let p2: string;
  let p3: string;
  let seniors: string; // 15%, no code
  let thyroid: string; // 20% on TSH only, at most 25
  let lipidFixed: string; // 200 off the lipid package (more than its price)
  let summer: string; // code SUMMER-25: 50 off orders of 100+, twice in all
  let welcome: string; // code WELCOME: 10%, once per patient
  let vip: string; // 30%, needs the discounts permission in the branch

  const D = '/api/v1/catalog/discounts';
  const order = (c: HostClient, body: Record<string, unknown>) => c.post('/api/v1/orders', { patientId: p1, branchId: s.branchA, items: [{ testId: glu }], ...body });
  const quote = (c: HostClient, body: Record<string, unknown>) => c.post('/api/v1/orders/quote', { patientId: p1, branchId: s.branchA, items: [{ testId: glu }], ...body });
  const create = async (c: HostClient, body: Record<string, unknown>) => {
    const r = await c.post(D, body);
    if (r.status !== 201) throw new Error(`discount: ${JSON.stringify(r.body)}`);
    return r.body.id as string;
  };

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    manager = (await staffWith(t, s, { roleKeys: ['BRANCH_MANAGER'], branchIds: [s.branchA] })).c;
    accountant = (await staffWith(t, s, { roleKeys: ['ACCOUNTANT'], branchIds: [s.branchA, s.branchB] })).c;
    const mk = async (code: string, nameAr: string, price: string) => (await s.owner.post('/api/v1/catalog/tests', { code, nameAr, nameEn: code, turnaroundHours: 4, price })).body.id as string;
    glu = await mk('GLU', 'سكر', '80');
    chol = await mk('CHOL', 'كوليسترول', '60');
    tsh = await mk('TSH', 'غدة', '150');
    const tg = await mk('TG', 'دهون ثلاثية', '70');
    pkg = (await s.owner.post('/api/v1/catalog/packages', { code: 'LIPID', nameAr: 'باقة الدهون', nameEn: 'Lipids', testIds: [chol, tg], price: '110' })).body.id;
    p1 = (await s.owner.post('/api/v1/patients', { fullNameAr: 'مريض أول', phone: '01055500201' })).body.id;
    p2 = (await s.owner.post('/api/v1/patients', { fullNameAr: 'مريض تاني', phone: '01055500202' })).body.id;
    p3 = (await s.owner.post('/api/v1/patients', { fullNameAr: 'مريض تالت', phone: '01055500203' })).body.id;
  });
  afterAll(() => t.close());

  it('lets only people with the discounts permission on every branch define discounts, with clean codes and sane terms', async () => {
    expect((await reception.post(D, { nameAr: 'خصم', type: 'PERCENT', value: '10' })).body.error.code).toBe('PERMISSION_DENIED');
    expect((await reception.get(D)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await manager.post(D, { nameAr: 'خصم الفرع', type: 'PERCENT', value: '10' })).body.error.code).toBe('OUT_OF_SCOPE');

    const r = await s.owner.post(D, { nameAr: 'كبار السن', type: 'PERCENT', value: '15' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      nameAr: 'كبار السن', nameEn: null, code: null, type: 'PERCENT', value: '15.00', maxAmount: null, minSubtotal: null, maxUses: null, oncePerPatient: false,
      validFrom: null, validTo: null, requiresPermission: false, isActive: true, targets: [], uses: 0, given: '0.00', locked: false, state: 'ACTIVE',
    });
    seniors = r.body.id;

    // codes: case, spaces and Arabic digits do not matter
    const c = await accountant.post(D, { nameAr: 'عرض الصيف', code: ' summer-٢٥ ', type: 'FIXED', value: '50', minSubtotal: '100', maxUses: 2, validFrom: labDay(), validTo: labDay(30) });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ code: 'SUMMER-25', value: '50.00', minSubtotal: '100.00', maxUses: 2, validFrom: labDay(), validTo: labDay(30), state: 'ACTIVE' });
    summer = c.body.id;
    expect((await s.owner.post(D, { nameAr: 'تاني', code: 'Summer-25', type: 'PERCENT', value: '5' })).body.error.code).toBe('CODE_TAKEN');

    thyroid = await create(s.owner, { nameAr: 'خصم الغدة', type: 'PERCENT', value: '20', maxAmount: '25', targets: [{ testId: tsh }] });
    lipidFixed = await create(s.owner, { nameAr: 'باقة الدهون بنص التمن', type: 'FIXED', value: '200', targets: [{ packageId: pkg }] });
    welcome = await create(s.owner, { nameAr: 'أول زيارة', code: 'welcome', type: 'PERCENT', value: '10', oncePerPatient: true });
    vip = await create(s.owner, { nameAr: 'خصم الإدارة', type: 'PERCENT', value: '30', requiresPermission: true });

    const bad = async (body: Record<string, unknown>) => (await s.owner.post(D, { nameAr: 'غلط', type: 'PERCENT', value: '10', ...body })).body.error;
    expect(await bad({ value: '120' })).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ path: 'value' }] });
    expect(await bad({ value: '0' })).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await bad({ type: 'FIXED', value: '30', maxAmount: '10' })).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ path: 'maxAmount' }] });
    expect(await bad({ validFrom: labDay(5), validTo: labDay(1) })).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ path: 'validTo' }] });
    expect(await bad({ code: 'ab' })).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await bad({ code: 'خصم10' })).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await bad({ targets: [{ testId: glu }, { testId: glu }] })).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ path: 'targets' }] });
    expect(await bad({ targets: [{ testId: glu, packageId: pkg }] })).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await bad({ commissionPercent: 5 })).toMatchObject({ code: 'VALIDATION_ERROR' });
    // another lab's test is simply unknown here
    const foreign = (await other.owner.post('/api/v1/catalog/tests', { code: 'X1', nameAr: 'غريب', nameEn: 'Foreign', turnaroundHours: 1, price: '1' })).body.id;
    expect(await bad({ targets: [{ testId: foreign }] })).toMatchObject({ code: 'TARGET_INVALID' });

    // the branch manager may look; every list item names what it covers
    const list = (await manager.get(D)).body.items as { id: string; targets: { nameAr: string; code: string }[] }[];
    expect(list.map((x) => x.id)).toEqual(expect.arrayContaining([seniors, summer, thyroid, lipidFixed, welcome, vip]));
    expect(list.find((x) => x.id === thyroid)!.targets).toEqual([{ testId: tsh, packageId: null, code: 'TSH', nameAr: 'غدة' }]);

    // another lab sees none of them and cannot touch them
    expect((await other.owner.get(D)).body.items).toEqual([]);
    expect((await other.owner.patch(`${D}/${seniors}`, { isActive: false })).status).toBe(404);
    expect((await other.owner.delete(`${D}/${seniors}`)).status).toBe(404);

    const log = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'discount.create', entityId: summer } });
    expect(log?.after).toMatchObject({ code: 'SUMMER-25', type: 'FIXED', value: '50.00', maxUses: 2 });
  });

  it('applies a picked discount beyond the manual limit, only on the lines it covers, and keeps its name on the order', async () => {
    // the manual limit still holds for reception (none by default)
    expect((await order(reception, { discount: { type: 'PERCENT', value: '5', reason: 'عميل دائم' } })).body.error.code).toBe('DISCOUNT_LIMIT');
    expect((await order(reception, { discount: { type: 'FIXED', value: '0', reason: 'عميل دائم' } })).body.error.code).toBe('VALIDATION_ERROR');

    const q = await quote(reception, { items: [{ testId: glu }, { testId: chol }], discountId: seniors });
    expect(q.status).toBe(200);
    expect(q.body).toMatchObject({ subtotal: '140.00', discountTotal: '21.00', total: '119.00', discount: { kind: 'RULE', discountId: seniors, name: 'كبار السن', code: null } });
    const o = await order(reception, { items: [{ testId: glu }, { testId: chol }], discountId: seniors, expectedTotal: '119' });
    expect(o.status).toBe(201);
    expect(o.body).toMatchObject({ subtotal: '140.00', discountTotal: '21.00', total: '119.00', discount: { kind: 'RULE', name: 'كبار السن', reason: null } });
    expect(cents(o.body.items)).toBe(2100);
    expect(o.body.invoice).toMatchObject({ discountTotal: '21.00', total: '119.00', balanceDue: '119.00' });

    // a percentage on one test, capped
    const th = await order(reception, { items: [{ testId: glu }, { testId: tsh }], discountId: thyroid });
    expect(th.body).toMatchObject({ subtotal: '230.00', discountTotal: '25.00', total: '205.00' });
    expect(th.body.items.map((i: { nameAr: string; discount: string }) => [i.nameAr, i.discount])).toEqual([['سكر', '0.00'], ['غدة', '25.00']]);
    // a fixed amount never takes off more than the lines it covers
    const lp = await order(reception, { items: [{ packageId: pkg }, { testId: glu }], discountId: lipidFixed });
    expect(lp.body).toMatchObject({ discountTotal: '110.00', total: '80.00' });
    expect(lp.body.items.map((i: { discount: string }) => i.discount)).toEqual(['110.00', '0.00']);

    expect((await quote(reception, { items: [{ testId: glu }], discountId: thyroid })).body.error.code).toBe('DISCOUNT_NOT_APPLICABLE');
    expect((await quote(reception, { discountId: summer })).body.error.code).toBe('DISCOUNT_NEEDS_CODE');
    expect((await quote(reception, { discountId: seniors, discountCode: 'WELCOME' })).body.error.code).toBe('VALIDATION_ERROR');
    expect((await quote(reception, { discountId: seniors, discount: { type: 'FIXED', value: '1', reason: 'كمان' } })).body.error.code).toBe('VALIDATION_ERROR');
    const foreign = (await other.owner.post(D, { nameAr: 'خصم معمل تاني', type: 'PERCENT', value: '50' })).body.id;
    expect((await quote(reception, { discountId: foreign })).body.error.code).toBe('DISCOUNT_INVALID');

    // the home-visit fee is never discounted: covered by the order tests; here the audit keeps what was applied
    const log = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'order.create', entityId: o.body.id } });
    expect(log?.metadata).toMatchObject({ discount: { discountId: seniors, name: 'كبار السن', code: null, amount: '21.00' } });
  });

  it('takes codes as typed, with a minimum, limited uses and once per patient; a cancelled order gives its use back', async () => {
    expect((await quote(reception, { discountCode: 'NOPE-1' })).body.error.code).toBe('DISCOUNT_CODE_INVALID');
    expect((await quote(reception, { discountCode: 'summer-٢٥' })).body.error).toMatchObject({ code: 'DISCOUNT_MIN_SUBTOTAL', details: { minSubtotal: '100.00' } });
    const first = await order(reception, { items: [{ testId: glu }, { testId: chol }], discountCode: 'summer-25' });
    expect(first.body).toMatchObject({ discountTotal: '50.00', total: '90.00', discount: { kind: 'RULE', name: 'عرض الصيف', code: 'SUMMER-25' } });
    const second = await order(reception, { patientId: p2, items: [{ testId: tsh }], discountCode: 'SUMMER-25' });
    expect(second.body).toMatchObject({ discountTotal: '50.00', total: '100.00' });
    expect((await quote(reception, { patientId: p3, items: [{ testId: tsh }], discountCode: 'SUMMER-25' })).body.error).toMatchObject({ code: 'DISCOUNT_USED_UP', details: { maxUses: 2 } });
    expect((await order(reception, { patientId: p3, items: [{ testId: tsh }], discountCode: 'SUMMER-25' })).body.error.code).toBe('DISCOUNT_USED_UP');
    expect((await s.owner.post(`/api/v1/orders/${second.body.id}/cancel`, { reason: 'المريض مشي' })).status).toBe(200);
    expect((await order(reception, { patientId: p3, items: [{ testId: tsh }], discountCode: 'SUMMER-25' })).status).toBe(201);
    const list = (await accountant.get(D)).body.items as { id: string; uses: number; given: string; state: string; locked: boolean }[];
    expect(list.find((x) => x.id === summer)).toMatchObject({ uses: 2, given: '100.00', state: 'USED_UP', locked: true });

    const w = await order(reception, { patientId: p1, discountCode: 'Welcome' });
    expect(w.body).toMatchObject({ discountTotal: '8.00', total: '72.00' });
    const again = await order(reception, { patientId: p1, items: [{ testId: chol }], discountCode: 'WELCOME' });
    expect(again.body.error).toMatchObject({ code: 'DISCOUNT_ALREADY_USED', details: { orderNo: w.body.orderNo } });
    expect((await order(reception, { patientId: p2, items: [{ testId: chol }], discountCode: 'WELCOME' })).body.discountTotal).toBe('6.00');
  });

  it('checks the days in the lab calendar, the on-off switch and who may apply a restricted discount', async () => {
    const later = await create(s.owner, { nameAr: 'عرض الشهر الجاي', type: 'PERCENT', value: '10', validFrom: labDay(2) });
    const over = await create(s.owner, { nameAr: 'عرض خلص', type: 'PERCENT', value: '10', validFrom: labDay(-10), validTo: labDay(-1) });
    const off = await create(s.owner, { nameAr: 'عرض موقوف', type: 'PERCENT', value: '10', isActive: false });
    const lastDay = await create(s.owner, { nameAr: 'آخر يوم النهارده', type: 'PERCENT', value: '10', validTo: labDay() });
    expect((await quote(reception, { discountId: later })).body.error).toMatchObject({ code: 'DISCOUNT_NOT_STARTED', details: { validFrom: labDay(2) } });
    expect((await quote(reception, { discountId: over })).body.error).toMatchObject({ code: 'DISCOUNT_EXPIRED', details: { validTo: labDay(-1) } });
    expect((await quote(reception, { discountId: off })).body.error.code).toBe('DISCOUNT_INACTIVE');
    expect((await quote(reception, { discountId: lastDay })).body.discountTotal).toBe('8.00');

    const states = Object.fromEntries(((await s.owner.get(D)).body.items as { id: string; state: string }[]).map((x) => [x.id, x.state]));
    expect([states[later], states[over], states[off], states[lastDay]]).toEqual(['SCHEDULED', 'EXPIRED', 'OFF', 'ACTIVE']);

    // a restricted discount: reception cannot apply it or see it; the branch manager can, in their branch
    const r = await quote(reception, { discountId: vip });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('DISCOUNT_NEEDS_PERMISSION');
    const forReception = ((await reception.get(`${D}/available?branchId=${s.branchA}`)).body.items as { id: string }[]).map((x) => x.id);
    expect(forReception).toContain(seniors);
    expect(forReception).toContain(lastDay);
    for (const id of [vip, summer, welcome, later, over, off]) expect(forReception).not.toContain(id);
    const forManager = (await manager.get(`${D}/available?branchId=${s.branchA}`)).body.items as { id: string; remaining: number | null }[];
    expect(forManager.map((x) => x.id)).toContain(vip);
    expect(forManager.find((x) => x.id === seniors)!.remaining).toBeNull();
    expect((await order(manager, { patientId: p2, discountId: vip })).body).toMatchObject({ discountTotal: '24.00', total: '56.00' });
    expect((await reception.get(`${D}/available?branchId=${s.branchB}`)).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await manager.post('/api/v1/orders/quote', { patientId: p2, branchId: s.branchB, items: [{ testId: glu }], discountId: vip })).status).toBe(403);
  });

  it('freezes the terms of a used discount but lets it be renamed, rescheduled, capped or switched off, and never deleted', async () => {
    const locked = await s.owner.patch(`${D}/${seniors}`, { value: '20' });
    expect(locked.status).toBe(409);
    expect(locked.body.error).toMatchObject({ code: 'DISCOUNT_LOCKED', details: { fields: ['value'] } });
    expect((await s.owner.patch(`${D}/${thyroid}`, { targets: [{ testId: tsh }, { testId: glu }] })).body.error.code).toBe('DISCOUNT_LOCKED');
    expect((await s.owner.patch(`${D}/${welcome}`, { code: 'HELLO' })).body.error.code).toBe('DISCOUNT_LOCKED');

    // sending the same terms with a new name is fine (the screen sends the whole form)
    const renamed = await accountant.patch(`${D}/${seniors}`, { nameAr: 'خصم كبار السن', type: 'PERCENT', value: '15', targets: [], validTo: labDay(60), maxUses: 50 });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ nameAr: 'خصم كبار السن', value: '15.00', validTo: labDay(60), maxUses: 50, locked: true });
    expect((await s.owner.patch(`${D}/${summer}`, { maxUses: 1 })).body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ path: 'maxUses' }] });
    expect((await s.owner.patch(`${D}/${summer}`, { maxUses: 3 })).body).toMatchObject({ maxUses: 3, state: 'ACTIVE' });

    // the order keeps the name the discount had then
    const audit = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'discount.update', entityId: seniors } });
    expect(audit).toMatchObject({ before: { nameAr: 'كبار السن', validTo: null, maxUses: null }, after: { nameAr: 'خصم كبار السن', validTo: labDay(60), maxUses: 50 } });
    const created = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'order.create', metadata: { path: ['discount', 'discountId'], equals: seniors } } });
    expect((await reception.get(`/api/v1/orders/${created!.entityId}`)).body.discount).toMatchObject({ name: 'كبار السن' });

    expect((await s.owner.patch(`${D}/${seniors}`, { isActive: false })).body.state).toBe('OFF');
    expect((await quote(reception, { discountId: seniors })).body.error.code).toBe('DISCOUNT_INACTIVE');
    expect((await s.owner.delete(`${D}/${seniors}`)).body.error).toMatchObject({ code: 'DISCOUNT_IN_USE' });

    // an unused discount can change anything, and can be deleted
    const spare = await create(s.owner, { nameAr: 'تجربة', type: 'PERCENT', value: '10' });
    expect((await s.owner.patch(`${D}/${spare}`, { type: 'FIXED', value: '15', code: 'try-1' })).body).toMatchObject({ type: 'FIXED', value: '15.00', code: 'TRY-1' });
    expect((await s.owner.patch(`${D}/${spare}`, { maxAmount: '5' })).body.error.code).toBe('VALIDATION_ERROR');
    expect((await s.owner.delete(`${D}/${spare}`)).body).toEqual({ deleted: true });
    expect(((await s.owner.get(D)).body.items as { id: string }[]).map((x) => x.id)).not.toContain(spare);
    expect(await t.platformDb.auditLog.count({ where: { tenantId: s.lab.id, action: 'discount.delete', entityId: spare } })).toBe(1);
    expect((await manager.patch(`${D}/${vip}`, { isActive: false })).body.error.code).toBe('OUT_OF_SCOPE');
  });

  it('logs every discounted order for finance, by discount and by staff member, within the reader’s branches', async () => {
    // a manual discount by the owner in branch B, one by the manager in branch A
    await s.owner.put('/api/v1/settings/billing', { discountLimitPercent: '10' });
    const b = await s.owner.post('/api/v1/orders', { patientId: p3, branchId: s.branchB, items: [{ testId: tsh }], discount: { type: 'PERCENT', value: '40', reason: 'حالة إنسانية' } });
    expect(b.body).toMatchObject({ discountTotal: '60.00', discount: { kind: 'MANUAL', reason: 'حالة إنسانية', name: null } });
    const m = await order(manager, { patientId: p2, items: [{ testId: chol }], discount: { type: 'FIXED', value: '6', reason: 'عميل دائم' } });
    expect(m.body.discountTotal).toBe('6.00');

    const today = labDay();
    const all = await accountant.get(`/api/v1/finance/discounts?from=${today}&to=${today}`);
    expect(all.status).toBe(200);
    // ready-made: 21 + 25 + 110 (picked) + 50 + 50 (code, one cancelled order left out) + 8 + 6 (welcome) + 24 (vip) ; manual: 60 + 6
    expect(all.body.totals).toEqual({
      orders: 10, amount: '360.00', rule: { orders: 8, amount: '294.00' }, manual: { orders: 2, amount: '66.00' },
    });
    const by = Object.fromEntries((all.body.byDiscount as { discountId: string; orders: number; amount: string; name: string }[]).map((x) => [x.discountId, [x.orders, x.amount]]));
    expect(by[summer]).toEqual([2, '100.00']);
    expect(by[seniors]).toEqual([1, '21.00']);
    expect(by[welcome]).toEqual([2, '14.00']);
    const staff = all.body.byStaff as { name: string; orders: number; amount: string; maxPercent: string }[];
    expect(staff.map((x) => [x.orders, x.amount, x.maxPercent])).toEqual([[1, '60.00', '40'], [1, '6.00', '10']]);
    const rows = all.body.rows.items as { orderNo: string; kind: string; name: string | null; code: string | null; reason: string | null; percent: string; branch: { id: string } }[];
    expect(all.body.rows.total).toBe(10);
    expect(rows.find((x) => x.orderNo === b.body.orderNo)).toMatchObject({ kind: 'MANUAL', reason: 'حالة إنسانية', percent: '40', branch: { id: s.branchB } });
    expect(rows.filter((x) => x.code === 'SUMMER-25')).toHaveLength(2);

    expect((await accountant.get(`/api/v1/finance/discounts?from=${today}&to=${today}&kind=MANUAL`)).body.rows.total).toBe(2);
    expect((await accountant.get(`/api/v1/finance/discounts?from=${today}&to=${today}&discountId=${summer}&pageSize=1`)).body.rows).toMatchObject({ total: 2, pageSize: 1 });

    // the branch manager sees branch A only
    const mine = await manager.get(`/api/v1/finance/discounts?from=${today}&to=${today}`);
    expect(mine.body.totals.manual).toEqual({ orders: 1, amount: '6.00' });
    expect((await manager.get(`/api/v1/finance/discounts?from=${today}&to=${today}&branchId=${s.branchB}`)).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await reception.get(`/api/v1/finance/discounts?from=${today}&to=${today}`)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await other.owner.get(`/api/v1/finance/discounts?from=${today}&to=${today}`)).body.totals.orders).toBe(0);
    expect((await accountant.get(`/api/v1/finance/discounts?from=${today}&to=${labDay(-3)}`)).status).toBe(400);
  });
});
