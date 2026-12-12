import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

/** Today's date in the lab's time zone (labs default to Africa/Cairo). */
const labDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offsetDays * 86_400_000));

describe('money reports and closing the cash drawer', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient; // RECEPTION, branch A: works the drawer, no finance reports
  let manager: HostClient; // BRANCH_MANAGER, branch A only
  let accountant: HostClient; // all branches
  let drawerA: string;
  let drawerB: string;
  let a2Invoice: string;
  const today = labDay();

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    manager = (await staffWith(t, s, { roleKeys: ['BRANCH_MANAGER'], branchIds: [s.branchA] })).c;
    accountant = (await staffWith(t, s, { roleKeys: ['ACCOUNTANT'], branchIds: [s.branchA, s.branchB] })).c;
    const mk = async (code: string, price: string) => (await s.owner.post('/api/v1/catalog/tests', { code, nameAr: `تحليل ${code}`, nameEn: `Test ${code}`, turnaroundHours: 24, price })).body.id as string;
    const glu = await mk('GLU', '100');
    const tsh = await mk('TSH', '250');
    const patientId = (await s.owner.post('/api/v1/patients', { fullNameAr: 'مريض التقارير', phone: '01055500077' })).body.id;

    drawerA = (await reception.post('/api/v1/cash-sessions/open', { branchId: s.branchA, openingFloat: '100' })).body.id;
    drawerB = (await s.owner.post('/api/v1/cash-sessions/open', { branchId: s.branchB, openingFloat: '0' })).body.id;
    const order = async (c: HostClient, branchId: string, items: string[]) => (await c.post('/api/v1/orders', { patientId, branchId, items: items.map((testId) => ({ testId })) })).body;
    const pay = (c: HostClient, invoiceId: string, body: Record<string, unknown>) => c.post(`/api/v1/invoices/${invoiceId}/payments`, body);

    const a1 = await order(reception, s.branchA, [glu, tsh]); // 350, paid cash
    expect((await pay(reception, a1.invoice.id, { method: 'CASH', amount: '350' })).status).toBe(201);
    const a2 = await order(reception, s.branchA, [glu]); // 100, 40 by card, 60 still owed
    a2Invoice = a2.invoice.id;
    expect((await pay(reception, a2.invoice.id, { method: 'CARD', amount: '40', reference: 'POS-9' })).status).toBe(201);
    const a3 = await order(reception, s.branchA, [tsh]); // 250 cash, then cancelled and refunded in cash
    const paid = (await pay(reception, a3.invoice.id, { method: 'CASH', amount: '250' })).body;
    await s.owner.post(`/api/v1/orders/${a3.id}/cancel`, { reason: 'المريض مشي' });
    const refund = (await reception.post(`/api/v1/payments/${paid.order.invoice.payments[0].id}/refunds`, { amount: '250', reason: 'المريض مشي' })).body.refund.id;
    expect((await accountant.post(`/api/v1/refunds/${refund}/approve`)).body).toEqual({ status: 'PROCESSED' });
    const b1 = await order(s.owner, s.branchB, [glu]); // 100 cash at branch B
    expect((await pay(s.owner, b1.invoice.id, { method: 'CASH', amount: '100' })).status).toBe(201);
  });
  afterAll(() => t.close());

  const summary = (c: HostClient, qs: string) => c.get(`/api/v1/finance/reports/summary?${qs}`);

  it('sums billed, collected, refunded and voided money for the day, by method, branch, cashier and test', async () => {
    const r = await summary(accountant, `from=${today}&to=${today}`);
    expect(r.status).toBe(200);
    expect(r.body.totals).toEqual({
      billed: '550.00', invoices: 3, grossBeforeDiscount: '550.00', discounts: '0.00',
      collected: '740.00', payments: 4, refunded: '250.00', refunds: 1, net: '490.00',
      expenses: '0.00', expenseCount: 0, doctorServices: '0.00', doctorServiceCount: 0, netAfterExpenses: '490.00', payable: '0.00', payableCount: 0,
      voided: '250.00', voidedInvoices: 1,
    });
    expect(r.body.byMethod).toEqual([
      { method: 'CARD', count: 1, collected: '40.00', refunded: '0.00', net: '40.00' },
      { method: 'CASH', count: 3, collected: '700.00', refunded: '250.00', net: '450.00' },
    ]);
    expect(r.body.daily).toEqual([{ date: today, invoices: 3, billed: '550.00', collected: '740.00', refunded: '250.00', net: '490.00', expenses: '0.00', doctorServices: '0.00', netAfterExpenses: '490.00' }]);
    const branches = Object.fromEntries(r.body.byBranch.map((b: { branchId: string }) => [b.branchId, b]));
    expect(branches[s.branchA]).toMatchObject({ billed: '450.00', collected: '640.00', refunded: '250.00', net: '390.00' });
    expect(branches[s.branchB]).toMatchObject({ billed: '100.00', collected: '100.00', refunded: '0.00', net: '100.00' });
    expect(r.body.byCashier.map((c: { amount: string; count: number }) => [c.amount, c.count])).toEqual([['640.00', 3], ['100.00', 1]]);
    expect(r.body.byCashier[0].byMethod).toEqual({ CASH: '600.00', CARD: '40.00' });
    // the cancelled order's test is not counted as sold
    expect(r.body.topItems.map((x: { name: string; count: number; net: string }) => [x.name, x.count, x.net])).toEqual([
      ['تحليل GLU', 3, '300.00'],
      ['تحليل TSH', 1, '250.00'],
    ]);
    // nothing about referring doctors is reported: no revenue or anything else per doctor. The only doctor figures
    // are the lab-wide fees paid under service contracts, an expense like any other.
    expect(JSON.stringify(r.body)).not.toMatch(/referr/i);
    expect([...new Set(JSON.stringify(r.body).match(/"[A-Za-z]*doctor[A-Za-z]*":/gi))]).toEqual(['"doctorServices":', '"doctorServiceCount":']);
  });

  it('counts only branches the caller may see, and only the caller’s own lab', async () => {
    const mine = await summary(manager, `from=${today}&to=${today}`);
    expect(mine.body.totals).toMatchObject({ billed: '450.00', collected: '640.00', refunded: '250.00' });
    expect(mine.body.byBranch.map((b: { branchId: string }) => b.branchId)).toEqual([s.branchA]);
    expect((await summary(manager, `from=${today}&to=${today}&branchId=${s.branchB}`)).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await summary(reception, `from=${today}&to=${today}`)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await reception.get('/api/v1/finance/reports/receivables')).body.error.code).toBe('PERMISSION_DENIED');

    // another lab passing this lab's branch id sees nothing of it
    const theirs = await summary(other.owner, `from=${today}&to=${today}&branchId=${s.branchA}`);
    expect(theirs.body.totals).toMatchObject({ billed: '0.00', collected: '0.00', refunded: '0.00', invoices: 0 });
    expect((await other.owner.get('/api/v1/finance/reports/receivables')).body).toMatchObject({ total: '0.00', count: 0, invoices: [] });
  });

  it('uses whole days in the lab’s time zone and checks the range', async () => {
    expect((await summary(accountant, `from=${labDay(-3)}&to=${labDay(-1)}`)).body.totals).toMatchObject({ billed: '0.00', collected: '0.00' });
    expect((await summary(accountant, `from=${labDay(-1)}&to=${today}`)).body.totals.collected).toBe('740.00');
    expect((await summary(accountant, `from=${today}&to=${labDay(-1)}`)).status).toBe(400);
    expect((await summary(accountant, `from=${labDay(-400)}&to=${today}`)).status).toBe(400);
    expect((await summary(accountant, `from=2026-13-01&to=${today}`)).status).toBe(400);
    expect((await summary(accountant, `from=${today}`)).status).toBe(400);
  });

  it('lists what patients still owe with age buckets', async () => {
    const r = await accountant.get('/api/v1/finance/reports/receivables');
    expect(r.body).toMatchObject({ total: '60.00', count: 1, truncated: false });
    expect(r.body.buckets).toEqual([
      { key: '0-7', count: 1, amount: '60.00' },
      { key: '8-30', count: 0, amount: '0.00' },
      { key: '31-90', count: 0, amount: '0.00' },
      { key: '90+', count: 0, amount: '0.00' },
    ]);
    expect(r.body.invoices[0]).toMatchObject({ id: a2Invoice, total: '100.00', amountPaid: '40.00', balanceDue: '60.00', ageDays: 0, patient: { fullNameAr: 'مريض التقارير' } });
    expect((await accountant.get(`/api/v1/finance/reports/receivables?branchId=${s.branchB}`)).body.total).toBe('0.00');
  });

  it('closing with a difference needs a reason, and the closing sheet lists what is behind the figures', async () => {
    expect((await manager.post(`/api/v1/cash-sessions/${drawerA}/review`, { note: 'تمام' })).body.error.code).toBe('CASH_DRAWER_OPEN');
    // float 100 + cash 350 + 250 − cash refund 250
    const noReason = await reception.post(`/api/v1/cash-sessions/${drawerA}/close`, { countedCash: '440' });
    expect(noReason.body.error).toMatchObject({ code: 'VARIANCE_NOTE_REQUIRED', details: { expectedCash: '450.00', variance: '-10.00' } });
    const closed = await reception.post(`/api/v1/cash-sessions/${drawerA}/close`, { countedCash: '440', notes: 'ناقص 10 فكّة' });
    expect(closed.body).toMatchObject({ status: 'CLOSED', expectedCash: '450.00', countedCash: '440.00', variance: '-10.00' });

    const sheet = await reception.get(`/api/v1/cash-sessions/${drawerA}`);
    expect(sheet.status).toBe(200);
    expect(sheet.body).toMatchObject({ status: 'CLOSED', openingFloat: '100.00', cashIn: '600.00', cashRefunds: '250.00', expectedCash: '450.00', branch: { nameAr: expect.any(String) } });
    expect(sheet.body.cashPayments.map((x: { amount: string }) => x.amount)).toEqual(['350.00', '250.00']);
    expect(sheet.body.cashRefundList).toMatchObject([{ amount: '250.00', reason: 'المريض مشي' }]);
    expect(sheet.body.payments).toEqual(expect.arrayContaining([{ method: 'CASH', count: 2, amount: '600.00' }, { method: 'CARD', count: 1, amount: '40.00' }]));
    expect((await other.owner.get(`/api/v1/cash-sessions/${drawerA}`)).status).toBe(404);
  });

  it('a second person reviews a closing; nobody reviews their own, and reviewed closings are final', async () => {
    expect((await reception.post(`/api/v1/cash-sessions/${drawerA}/review`, {})).body.error.code).toBe('PERMISSION_DENIED');
    expect((await manager.post(`/api/v1/cash-sessions/${drawerA}/review`, {})).body.error.code).toBe('REVIEW_NOTE_REQUIRED');
    const ok = await manager.post(`/api/v1/cash-sessions/${drawerA}/review`, { note: 'الفرق اتخصم من الوردية' });
    expect(ok.body).toMatchObject({ status: 'RECONCILED', reviewNote: 'الفرق اتخصم من الوردية', reconciledBy: { fullNameAr: expect.any(String) } });
    expect((await manager.post(`/api/v1/cash-sessions/${drawerA}/review`, { note: 'تاني' })).body.error.code).toBe('CASH_ALREADY_REVIEWED');
    const hist = (await accountant.get(`/api/v1/cash-sessions?branchId=${s.branchA}`)).body.history;
    expect(hist[0]).toMatchObject({ id: drawerA, status: 'RECONCILED' });

    // branch B: exact count, closed by the owner
    expect((await s.owner.post(`/api/v1/cash-sessions/${drawerB}/close`, { countedCash: '100' })).body).toMatchObject({ status: 'CLOSED', variance: '0.00' });
    expect((await s.owner.post(`/api/v1/cash-sessions/${drawerB}/review`, {})).body.error.code).toBe('SELF_REVIEW');
    expect((await manager.post(`/api/v1/cash-sessions/${drawerB}/review`, {})).status).toBe(404); // not their branch
    expect((await other.owner.post(`/api/v1/cash-sessions/${drawerB}/review`, {})).status).toBe(404);
    expect((await accountant.post(`/api/v1/cash-sessions/${drawerB}/review`, {})).body).toMatchObject({ status: 'RECONCILED', reviewNote: null });
  });
});
