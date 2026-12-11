import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

const labDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offsetDays * 86_400_000));
/** A tiny but real PNG header followed by some bytes. */
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake image body for the receipt test')]);

describe('expenses, receipts, suppliers and paying out of the drawer', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let manager: HostClient; // BRANCH_MANAGER of branch A: submits, pays cash from the drawer
  let accountant: HostClient; // approves, manages suppliers and categories
  let filesDir: string;
  let rent: string;
  let repair: string;
  let supplier: string;
  let big: string; // 1500, approved, paid by transfer
  let small: string; // 300, approved, paid cash
  let rejected: string;
  const today = labDay();

  beforeAll(async () => {
    filesDir = mkdtempSync(join(tmpdir(), 'labflow-files-'));
    process.env['FILE_STORAGE_DIR'] = filesDir;
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    manager = (await staffWith(t, s, { roleKeys: ['BRANCH_MANAGER'], branchIds: [s.branchA] })).c;
    accountant = (await staffWith(t, s, { roleKeys: ['ACCOUNTANT'], branchIds: [s.branchA, s.branchB] })).c;
  });
  afterAll(() => t.close());

  const expense = (c: HostClient, body: Record<string, unknown>) => c.post('/api/v1/expenses', { branchId: s.branchA, categoryId: rent, description: 'إيجار ديسمبر', amount: '1500', incurredOn: today, ...body });

  it('categories and suppliers are kept by the people allowed to', async () => {
    expect((await manager.post('/api/v1/expense-categories', { nameAr: 'إيجار' })).body.error.code).toBe('PERMISSION_DENIED');
    rent = (await accountant.post('/api/v1/expense-categories', { nameAr: 'إيجار' })).body.id;
    repair = (await accountant.post('/api/v1/expense-categories', { nameAr: 'صيانة أجهزة', nameEn: 'Equipment repair' })).body.id;
    expect((await accountant.post('/api/v1/expense-categories', { nameAr: 'إيجار' })).body.error.code).toBe('CATEGORY_EXISTS');
    expect((await manager.get('/api/v1/expense-categories')).body.map((c: { nameAr: string }) => c.nameAr)).toEqual(['إيجار', 'صيانة أجهزة']);

    expect((await manager.post('/api/v1/suppliers', { name: 'شركة الصيانة' })).body.error.code).toBe('PERMISSION_DENIED');
    expect((await accountant.post('/api/v1/suppliers', { name: 'شركة الصيانة', email: 'not-an-email' })).status).toBe(400);
    const sup = await accountant.post('/api/v1/suppliers', { name: 'شركة الصيانة', phone: '0225550000' });
    expect(sup.status).toBe(201);
    supplier = sup.body.id;
    expect((await accountant.post('/api/v1/suppliers', { name: 'شركة الصيانة ' })).body.error.code).toBe('SUPPLIER_EXISTS');
    // a submitter may pick a supplier from the list
    expect((await manager.get('/api/v1/suppliers')).body).toMatchObject([{ id: supplier, payable: '0.00', paid: '0.00' }]);
  });

  it('records an expense in the submitter’s own branch, dated today or before', async () => {
    expect((await expense(manager, { incurredOn: labDay(2) })).body.error.code).toBe('DATE_IN_FUTURE');
    expect((await expense(manager, { branchId: s.branchB })).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await expense(manager, { amount: '0' })).status).toBe(400);
    expect((await expense(manager, { amount: '10.005' })).status).toBe(400);
    const r = await expense(manager, {});
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'SUBMITTED', amount: '1500.00', incurredOn: today, category: { nameAr: 'إيجار' }, receipt: null });
    expect(r.body.expenseNo).toMatch(/^EXP-\d{4}-00001$/);
    big = r.body.id;
    small = (await expense(manager, { categoryId: repair, supplierId: supplier, description: 'تغيير فلتر جهاز', amount: '300' })).body.id;
    rejected = (await expense(manager, { categoryId: repair, description: 'حاجة مش مفهومة', amount: '50' })).body.id;
  });

  it('keeps the receipt encrypted on disk and only gives it back to this lab', async () => {
    const up = await manager.put(`/api/v1/expenses/${big}/receipt`, png, { 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent('عقد الإيجار.png') });
    expect(up.status).toBe(200);
    expect(up.body.receipt).toMatchObject({ mime: 'image/png', fileName: 'عقد الإيجار.png', sizeBytes: png.length });
    // a text file claiming to be an image, or no body at all
    expect((await manager.put(`/api/v1/expenses/${big}/receipt`, Buffer.from('<svg onload=alert(1)>'), { 'Content-Type': 'image/png' })).body.error.code).toBe('FILE_TYPE_NOT_ALLOWED');
    expect((await manager.put(`/api/v1/expenses/${big}/receipt`, Buffer.from('<html>'), { 'Content-Type': 'text/html' })).status).toBe(400);
    expect((await manager.put(`/api/v1/expenses/${big}/receipt`, Buffer.alloc(6 * 1024 * 1024, 1), { 'Content-Type': 'application/pdf' })).status).toBe(413);

    const got = await accountant.get(`/api/v1/expenses/${big}/receipt`);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(got.body as Buffer, png)).toBe(0);

    const labDir = join(filesDir, s.lab.id);
    const blobs = readdirSync(labDir);
    expect(blobs).toHaveLength(1);
    const blob = readFileSync(join(labDir, blobs[0]!));
    expect(blob.includes(Buffer.from('fake image body'))).toBe(false);
    expect(blob.subarray(0, 4).equals(png.subarray(0, 4))).toBe(false);

    expect((await other.owner.get(`/api/v1/expenses/${big}/receipt`)).status).toBe(404);
    expect((await other.owner.get(`/api/v1/expenses/${big}`)).status).toBe(404);
    expect((await other.owner.get('/api/v1/expenses')).body.total).toBe(0);
    // another lab cannot file an expense under this lab's category
    await other.owner.post('/api/v1/expense-categories', { nameAr: 'إيجار' });
    expect((await other.owner.post('/api/v1/expenses', { branchId: other.branchA, categoryId: rent, description: 'x', amount: '1', incurredOn: today })).body.error.code).toBe('CATEGORY_INVALID');
  });

  it('a different person approves or rejects; decisions are final', async () => {
    expect((await manager.post(`/api/v1/expenses/${big}/approve`)).body.error.code).toBe('PERMISSION_DENIED');
    const own = (await expense(accountant, { description: 'مصروف المحاسب نفسه', amount: '20' })).body.id;
    expect((await accountant.post(`/api/v1/expenses/${own}/approve`)).body.error.code).toBe('SELF_APPROVAL');

    expect((await accountant.post(`/api/v1/expenses/${big}/approve`)).body).toMatchObject({ status: 'APPROVED', approvedBy: { fullNameAr: expect.any(String) } });
    expect((await accountant.post(`/api/v1/expenses/${big}/approve`)).body.error.code).toBe('EXPENSE_DECIDED');
    expect((await accountant.post(`/api/v1/expenses/${small}/approve`)).body.status).toBe('APPROVED');
    expect((await accountant.post(`/api/v1/expenses/${rejected}/reject`, {})).status).toBe(400);
    expect((await accountant.post(`/api/v1/expenses/${rejected}/reject`, { reason: 'مفيش إيصال' })).body).toMatchObject({ status: 'REJECTED', rejectionReason: 'مفيش إيصال' });
    expect((await manager.put(`/api/v1/expenses/${rejected}/receipt`, png, { 'Content-Type': 'image/png' })).body.error.code).toBe('EXPENSE_LOCKED');
    expect((await manager.post(`/api/v1/expenses/${rejected}/pay`, { method: 'CASH' })).body.error.code).toBe('EXPENSE_NOT_PAYABLE');

    const list = (await accountant.get(`/api/v1/expenses?branchId=${s.branchA}`)).body;
    expect(list.totals).toMatchObject({ SUBMITTED: { count: 1, amount: '20.00' }, APPROVED: { count: 2, amount: '1800.00' }, REJECTED: { count: 1, amount: '50.00' } });
    expect((await accountant.get('/api/v1/expenses?status=APPROVED')).body.items.map((e: { id: string }) => e.id).sort()).toEqual([big, small].sort());
  });

  it('pays cash out of the open drawer only when it holds enough, other methods need a reference', async () => {
    expect((await manager.post(`/api/v1/expenses/${small}/pay`, { method: 'CASH' })).body.error.code).toBe('CASH_DRAWER_CLOSED');
    const drawer = (await manager.post('/api/v1/cash-sessions/open', { branchId: s.branchA, openingFloat: '1000' })).body.id;
    expect((await manager.post(`/api/v1/expenses/${big}/pay`, { method: 'CASH' })).body.error).toMatchObject({ code: 'INSUFFICIENT_CASH', details: { expectedCash: '1000.00' } });
    expect((await manager.post(`/api/v1/expenses/${big}/pay`, { method: 'BANK_TRANSFER', reference: 'TRX-1' })).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await accountant.post(`/api/v1/expenses/${big}/pay`, { method: 'BANK_TRANSFER' })).status).toBe(400);
    expect((await accountant.post(`/api/v1/expenses/${big}/pay`, { method: 'BANK_TRANSFER', reference: 'TRX-1' })).body).toMatchObject({ status: 'PAID', paymentMethod: 'BANK_TRANSFER', cashSessionId: null });
    expect((await accountant.post(`/api/v1/expenses/${big}/pay`, { method: 'CASH' })).body.error.code).toBe('EXPENSE_NOT_PAYABLE');

    const paid = await manager.post(`/api/v1/expenses/${small}/pay`, { method: 'CASH' });
    expect(paid.body).toMatchObject({ status: 'PAID', paymentMethod: 'CASH', cashSessionId: drawer, paidBy: { fullNameAr: expect.any(String) } });
    expect((await manager.put(`/api/v1/expenses/${small}/receipt`, png, { 'Content-Type': 'image/png' })).body.error.code).toBe('EXPENSE_LOCKED');

    const now = (await manager.get(`/api/v1/cash-sessions?branchId=${s.branchA}`)).body.current;
    expect(now).toMatchObject({ openingFloat: '1000.00', cashExpenses: '300.00', cashExpenseCount: 1, expectedCash: '700.00' });
    await manager.post(`/api/v1/cash-sessions/${drawer}/close`, { countedCash: '700' });
    const sheet = (await manager.get(`/api/v1/cash-sessions/${drawer}`)).body;
    expect(sheet.cashExpenseList).toMatchObject([{ amount: '300.00', description: 'تغيير فلتر جهاز', category: 'صيانة أجهزة', supplier: 'شركة الصيانة' }]);
    expect(sheet.variance).toBe('0.00');
  });

  it('shows paid expenses in the money report and on the supplier’s statement', async () => {
    const r = (await accountant.get(`/api/v1/finance/reports/summary?from=${today}&to=${today}`)).body;
    expect(r.totals).toMatchObject({ collected: '0.00', expenses: '1800.00', expenseCount: 2, netAfterExpenses: '-1800.00', payable: '0.00' });
    expect(r.byCategory).toMatchObject([
      { nameAr: 'إيجار', count: 1, amount: '1500.00' },
      { nameAr: 'صيانة أجهزة', count: 1, amount: '300.00' },
    ]);
    expect(r.daily).toMatchObject([{ date: today, expenses: '1800.00', netAfterExpenses: '-1800.00' }]);

    const st = (await accountant.get(`/api/v1/suppliers/${supplier}`)).body;
    expect(st).toMatchObject({ name: 'شركة الصيانة', paid: '300.00', payable: '0.00', pending: '0.00' });
    expect(st.expenses.map((e: { id: string }) => e.id)).toEqual([small]);
    expect((await other.owner.get(`/api/v1/suppliers/${supplier}`)).status).toBe(404);
    expect((await accountant.patch(`/api/v1/suppliers/${supplier}`, { isActive: false })).body.isActive).toBe(false);
    expect((await expense(manager, { supplierId: supplier, amount: '5' })).body.error.code).toBe('SUPPLIER_INVALID');
  });
});
