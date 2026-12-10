import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

describe('orders, invoices, payments, refunds and the cash drawer', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient; // RECEPTION in branch A only
  let accountant: HostClient; // approves refunds (two-step done)
  let patientId: string;
  let glu: string;
  let chol: string;
  let tsh: string;
  let pkg: string;

  const order = (c: HostClient, body: Record<string, unknown>, key?: string) =>
    c.post('/api/v1/orders', { patientId, branchId: s.branchA, ...body }, key ? { 'Idempotency-Key': key } : {});

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    accountant = (await staffWith(t, s, { roleKeys: ['ACCOUNTANT'] })).c;
    const mk = async (code: string, price: string) => (await s.owner.post('/api/v1/catalog/tests', { code, nameAr: `تحليل ${code}`, nameEn: `Test ${code}`, turnaroundHours: 24, price })).body.id as string;
    glu = await mk('GLU', '80');
    chol = await mk('CHOL', '60.50');
    tsh = await mk('TSH', '150');
    pkg = (await s.owner.post('/api/v1/catalog/packages', { code: 'CHECK', nameAr: 'باقة', nameEn: 'Check', testIds: [glu, chol], price: '120' })).body.id;
    patientId = (await s.owner.post('/api/v1/patients', { fullNameAr: 'مريض الطلبات', phone: '01055500011' })).body.id;
  });
  afterAll(() => t.close());

  it('prices an order on the server (branch price, package), and issues its invoice', async () => {
    await s.owner.put(`/api/v1/catalog/tests/${tsh}/branches`, [{ branchId: s.branchA, isAvailable: true, priceOverride: '170' }]);
    const r = await order(reception, { items: [{ packageId: pkg }, { testId: tsh }], expectedTotal: '290' });
    expect(r.status).toBe(201);
    expect(r.body.orderNo).toMatch(/^ORD-\d{4}-00001$/);
    expect(r.body).toMatchObject({ status: 'REGISTERED', subtotal: '290.00', discountTotal: '0.00', total: '290.00' });
    expect(r.body.items.map((i: { nameAr: string; unitPrice: string; tests: unknown[] }) => [i.nameAr, i.unitPrice, i.tests.length])).toEqual([
      ['باقة', '120.00', 2],
      ['تحليل TSH', '170.00', 0],
    ]);
    expect(r.body.invoice).toMatchObject({ status: 'ISSUED', total: '290.00', amountPaid: '0.00', balanceDue: '290.00' });
    expect(r.body.invoice.invoiceNo).toMatch(/^INV-\d{4}-00001$/);
    // a later price change does not touch the order
    await s.owner.post(`/api/v1/catalog/tests/${glu}/price`, { price: '95', reason: 'زيادة' });
    expect((await reception.get(`/api/v1/orders/${r.body.id}`)).body.total).toBe('290.00');
  });

  it('refuses stale prices, duplicates and tests not offered in the branch', async () => {
    expect((await order(reception, { items: [{ testId: chol }], expectedTotal: '50' })).body.error).toMatchObject({ code: 'PRICE_CHANGED', details: { total: '60.50' } });
    expect((await order(reception, { items: [{ packageId: pkg }, { testId: glu }] })).body.error.code).toBe('DUPLICATE_TEST');
    expect((await order(reception, { items: [{ testId: glu }, { testId: glu }] })).body.error.code).toBe('DUPLICATE_ITEM');
    await s.owner.put(`/api/v1/catalog/tests/${chol}/branches`, [{ branchId: s.branchB, isAvailable: false, priceOverride: null }]);
    expect((await s.owner.post('/api/v1/orders', { patientId, branchId: s.branchB, items: [{ testId: chol }] })).body.error.code).toBe('TEST_NOT_AVAILABLE');
    expect((await s.owner.post('/api/v1/orders', { patientId, branchId: s.branchB, items: [{ packageId: pkg }] })).body.error.code).toBe('PACKAGE_NOT_AVAILABLE');
    // another lab's test is simply unknown here
    const foreign = (await other.owner.post('/api/v1/catalog/tests', { code: 'X1', nameAr: 'غريب', nameEn: 'Foreign', turnaroundHours: 1, price: '1' })).body.id;
    expect((await order(reception, { items: [{ testId: foreign }] })).body.error.code).toBe('ITEM_INVALID');
  });

  it('limits staff discounts to what the lab allows, splitting them exactly over the lines', async () => {
    expect((await order(reception, { items: [{ testId: glu }], discount: { type: 'PERCENT', value: '5', reason: 'عميل دائم' } })).body.error.code).toBe('DISCOUNT_LIMIT');
    expect((await reception.put('/api/v1/settings/billing', { discountLimitPercent: '10' })).status).toBe(403);
    expect((await s.owner.put('/api/v1/settings/billing', { discountLimitPercent: '10' })).body).toEqual({ discountLimitPercent: '10' });
    const over = await order(reception, { items: [{ testId: glu }], discount: { type: 'FIXED', value: '10', reason: 'عميل دائم' } });
    expect(over.body.error).toMatchObject({ code: 'DISCOUNT_LIMIT', details: { limitPercent: '10' } });
    const ok = await order(reception, { items: [{ testId: glu }, { testId: chol }, { testId: tsh }], discount: { type: 'PERCENT', value: '10', reason: 'عميل دائم' } });
    expect(ok.status).toBe(201);
    // 95 + 60.50 + 170 = 325.50; 10% = 32.55 split so the parts add up exactly
    expect(ok.body).toMatchObject({ subtotal: '325.50', discountTotal: '32.55', total: '292.95' });
    const parts = ok.body.items.map((i: { discount: string }) => Math.round(Number(i.discount) * 100));
    expect(parts.reduce((a: number, b: number) => a + b, 0)).toBe(3255);
    // someone with catalog.discounts may go further
    expect((await s.owner.post('/api/v1/orders', { patientId, branchId: s.branchA, items: [{ testId: glu }], discount: { type: 'FIXED', value: '95', reason: 'حالة إنسانية' } })).body.invoice.status).toBe('PAID');
    expect((await order(s.owner, { items: [{ testId: glu }], discount: { type: 'FIXED', value: '96', reason: 'غلط' } })).body.error.code).toBe('DISCOUNT_INVALID');
  });

  it('keeps reception inside its branch', async () => {
    expect((await reception.post('/api/v1/orders', { patientId, branchId: s.branchB, items: [{ testId: tsh }] })).body.error.code).toBe('OUT_OF_SCOPE');
    const inB = (await s.owner.post('/api/v1/orders', { patientId, branchId: s.branchB, items: [{ testId: tsh }] })).body;
    expect((await reception.get(`/api/v1/orders/${inB.id}`)).status).toBe(404);
    const list = (await reception.get('/api/v1/orders?pageSize=100')).body;
    expect(list.items.every((o: { branch: { id: string } }) => o.branch.id === s.branchA)).toBe(true);
    expect((await reception.get(`/api/v1/orders?branchId=${s.branchB}`)).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await other.owner.get(`/api/v1/orders/${inB.id}`)).status).toBe(404);
  });

  it('takes cash only into an open drawer, card with a reference, and never more than the balance', async () => {
    const o = (await order(reception, { items: [{ testId: tsh }] })).body; // 170
    const pay = (body: Record<string, unknown>, key?: string) => reception.post(`/api/v1/invoices/${o.invoice.id}/payments`, body, key ? { 'Idempotency-Key': key } : {});
    expect((await pay({ method: 'CASH', amount: '100' })).body.error.code).toBe('CASH_DRAWER_CLOSED');
    const drawer = await reception.post('/api/v1/cash-sessions/open', { branchId: s.branchA, openingFloat: '200' });
    expect(drawer.status).toBe(201);
    expect((await reception.post('/api/v1/cash-sessions/open', { branchId: s.branchA, openingFloat: '0' })).body.error.code).toBe('CASH_DRAWER_OPEN');
    expect((await reception.post('/api/v1/cash-sessions/open', { branchId: s.branchB, openingFloat: '0' })).body.error.code).toBe('OUT_OF_SCOPE');

    const first = await pay({ method: 'CASH', amount: '100' }, 'pay-key-0001');
    expect(first.status).toBe(201);
    expect(first.body.payment.paymentNo).toMatch(/^RCT-\d{4}-00001$/);
    expect(first.body.order.invoice).toMatchObject({ status: 'PARTIALLY_PAID', amountPaid: '100.00', balanceDue: '70.00' });
    // the same click sent twice records one payment
    const again = await pay({ method: 'CASH', amount: '100' }, 'pay-key-0001');
    expect(again.body.payment.id).toBe(first.body.payment.id);
    expect((await pay({ method: 'CASH', amount: '50' }, 'pay-key-0001')).body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    expect((await pay({ method: 'CARD', amount: '70' })).status).toBe(400); // reference required
    expect((await pay({ method: 'ONLINE_GATEWAY', amount: '70', reference: 'x' })).status).toBe(400);
    expect((await pay({ method: 'CARD', amount: '70.01', reference: 'POS-1' })).body.error.code).toBe('OVERPAYMENT');
    const done = await pay({ method: 'CARD', amount: '70', reference: 'POS-1' });
    expect(done.body.order.invoice).toMatchObject({ status: 'PAID', balanceDue: '0.00', amountPaid: '170.00' });
    expect((await pay({ method: 'CASH', amount: '1' })).body.error.code).toBe('INVOICE_NOT_PAYABLE');

    const unpaid = (await reception.get('/api/v1/orders?unpaid=1&pageSize=100')).body.items.map((x: { id: string }) => x.id);
    expect(unpaid).not.toContain(o.id);
  });

  it('refunds a cancelled order only after a second person approves', async () => {
    const o = (await order(reception, { items: [{ testId: chol }] })).body; // 60.50
    const paid = (await reception.post(`/api/v1/invoices/${o.invoice.id}/payments`, { method: 'CASH', amount: '60.50' })).body;
    const paymentId = paid.order.invoice.payments[0].id;
    expect((await reception.post(`/api/v1/payments/${paymentId}/refunds`, { amount: '60.50', reason: 'المريض مشي' })).body.error.code).toBe('REFUND_NOT_ALLOWED');

    expect((await reception.post(`/api/v1/orders/${o.id}/cancel`, { reason: 'المريض مشي' })).body.error.code).toBe('PERMISSION_DENIED');
    const cancelled = await s.owner.post(`/api/v1/orders/${o.id}/cancel`, { reason: 'المريض مشي' });
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED', invoice: { status: 'VOID', amountPaid: '60.50', balanceDue: '0.00' } });
    expect((await reception.post(`/api/v1/invoices/${o.invoice.id}/payments`, { method: 'CASH', amount: '1' })).body.error.code).toBe('INVOICE_NOT_PAYABLE');

    expect((await reception.post(`/api/v1/payments/${paymentId}/refunds`, { amount: '61', reason: 'المريض مشي' })).body.error.code).toBe('REFUND_TOO_LARGE');
    const req = await reception.post(`/api/v1/payments/${paymentId}/refunds`, { amount: '60.50', reason: 'المريض مشي' });
    expect(req.status).toBe(201);
    const refundId = req.body.refund.id;
    expect((await reception.post(`/api/v1/refunds/${refundId}/approve`)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await accountant.get('/api/v1/refunds')).body.map((r: { id: string }) => r.id)).toContain(refundId);
    expect((await accountant.post(`/api/v1/refunds/${refundId}/approve`)).body).toEqual({ status: 'PROCESSED' });
    expect((await accountant.post(`/api/v1/refunds/${refundId}/approve`)).body.error.code).toBe('REFUND_DONE');
    const after = (await reception.get(`/api/v1/orders/${o.id}`)).body;
    expect(after.invoice).toMatchObject({ status: 'REFUNDED', amountPaid: '0.00' });
    expect(after.invoice.payments[0]).toMatchObject({ status: 'REFUNDED', refundable: '0.00' });
  });

  it('the requester of a refund cannot approve it', async () => {
    const o = (await order(s.owner, { items: [{ testId: chol }] })).body;
    const pm = (await s.owner.post(`/api/v1/invoices/${o.invoice.id}/payments`, { method: 'CASH', amount: '10' })).body.order.invoice.payments[0].id;
    await s.owner.post(`/api/v1/orders/${o.id}/cancel`, { reason: 'خطأ في التسجيل' });
    const r = (await s.owner.post(`/api/v1/payments/${pm}/refunds`, { amount: '10', reason: 'خطأ في التسجيل' })).body.refund.id;
    expect((await s.owner.post(`/api/v1/refunds/${r}/approve`)).body.error.code).toBe('SAME_PERSON');
    expect((await accountant.post(`/api/v1/refunds/${r}/reject`, { reason: 'محتاج مراجعة' })).body).toEqual({ status: 'REJECTED' });
  });

  it('closes the drawer against the expected cash', async () => {
    const list = (await reception.get(`/api/v1/cash-sessions?branchId=${s.branchA}`)).body;
    // float 200 + cash 100 + 60.50 + 10 (owner) − refunds paid out 60.50
    expect(list.current).toMatchObject({ openingFloat: '200.00', cashIn: '170.50', cashRefunds: '60.50', expectedCash: '310.00' });
    expect(list.current.payments.find((m: { method: string }) => m.method === 'CARD')).toMatchObject({ amount: '70.00', count: 1 });
    const closed = await reception.post(`/api/v1/cash-sessions/${list.current.id}/close`, { countedCash: '305', notes: 'ناقص 5' });
    expect(closed.body).toMatchObject({ status: 'CLOSED', expectedCash: '310.00', countedCash: '305.00', variance: '-5.00' });
    expect((await reception.post(`/api/v1/cash-sessions/${list.current.id}/close`, { countedCash: '1' })).body.error.code).toBe('CASH_DRAWER_CLOSED');
    expect((await reception.get(`/api/v1/cash-sessions?branchId=${s.branchA}`)).body.current).toBeNull();
  });

  it('counts orders against the monthly plan limit with a small buffer', async () => {
    const small = await seedLab(t, { branches: 5, users: 5, orders: 2 });
    const tid = (await small.owner.post('/api/v1/catalog/tests', { code: 'A1', nameAr: 'تحليل أ', nameEn: 'Test A', turnaroundHours: 1, price: '10' })).body.id;
    const pid = (await small.owner.post('/api/v1/patients', { fullNameAr: 'مريض' })).body.id;
    const make = () => small.owner.post('/api/v1/orders', { patientId: pid, branchId: small.branchA, items: [{ testId: tid }] });
    expect((await make()).body.overPlanLimit).toBe(false);
    expect((await make()).body.overPlanLimit).toBe(false);
    expect((await make()).body.overPlanLimit).toBe(true); // buffer: one more
    expect((await make()).body.error.code).toBe('PLAN_LIMIT_REACHED');
  });
});
