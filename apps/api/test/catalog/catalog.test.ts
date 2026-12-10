import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

describe('test catalog, prices and reference ranges', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let editor: HostClient; // catalog.update but no pricing
  let drafter: HostClient; // writes reference ranges
  let reviewer: HostClient; // approves them
  let refs: { categoryId: string; specimenTypeId: string; containerTypeId: string };
  let glucose: string;

  const testBody = (code: string, extra: Record<string, unknown> = {}) => ({
    code, nameAr: `تحليل ${code}`, nameEn: `Test ${code}`, turnaroundHours: 24, price: '150', ...refs, ...extra,
  });

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    editor = (await staffWith(t, s, { permissions: ['catalog.read', 'catalog.update'] })).c;
    drafter = (await staffWith(t, s, { permissions: ['catalog.read', 'catalog.ranges.edit'] })).c;
    reviewer = (await staffWith(t, s, { permissions: ['catalog.read', 'catalog.ranges.edit', 'catalog.ranges.approve'] })).c;
  });
  afterAll(() => t.close());

  it('starts empty and lets the lab define its own categories, specimens and containers', async () => {
    expect((await s.owner.get('/api/v1/catalog/tests')).body).toEqual([]);
    const cat = await s.owner.post('/api/v1/catalog/categories', { code: 'chem', nameAr: 'كيمياء', nameEn: 'Chemistry' });
    expect(cat.status).toBe(201);
    expect(cat.body.code).toBe('CHEM');
    expect((await s.owner.post('/api/v1/catalog/categories', { code: 'CHEM', nameAr: 'تاني', nameEn: 'Other' })).body.error.code).toBe('CODE_TAKEN');
    expect((await s.owner.patch(`/api/v1/catalog/categories/${cat.body.id}`, { parentId: cat.body.id })).body.error.code).toBe('PARENT_INVALID');
    const sp = await s.owner.post('/api/v1/catalog/specimen-types', { code: 'SERUM', nameAr: 'سيرم', nameEn: 'Serum' });
    const ct = await s.owner.post('/api/v1/catalog/container-types', { code: 'GOLD', nameAr: 'أنبوبة جل', nameEn: 'Gel tube', capColor: 'gold', volumeMl: '5' });
    expect(ct.body).toMatchObject({ capColor: 'gold', volumeMl: '5' });
    refs = { categoryId: cat.body.id, specimenTypeId: sp.body.id, containerTypeId: ct.body.id };
  });

  it('needs the pricing permission to set or change a price, and keeps a price history', async () => {
    expect((await editor.post('/api/v1/catalog/tests', testBody('GLU'))).body.error.code).toBe('PERMISSION_DENIED');
    const created = await s.owner.post('/api/v1/catalog/tests', testBody('glu', { nameEn: 'Fasting glucose', price: '80.5', internalCost: '20', defaultUnit: 'mg/dL', fastingHours: 8 }));
    expect(created.status).toBe(201);
    expect(created.body.price).toBe('80.50');
    glucose = created.body.id;
    // editing descriptive fields is fine without pricing; the price endpoint is not
    expect((await editor.patch(`/api/v1/catalog/tests/${glucose}`, { preparationAr: 'صيام 8 ساعات' })).status).toBe(200);
    expect((await editor.post(`/api/v1/catalog/tests/${glucose}/price`, { price: '90', reason: 'زيادة' })).body.error.code).toBe('PERMISSION_DENIED');
    expect((await editor.patch(`/api/v1/catalog/tests/${glucose}`, { price: '1' })).status).toBe(400);

    expect((await s.owner.post(`/api/v1/catalog/tests/${glucose}/price`, { price: '90', reason: '' })).status).toBe(400);
    expect((await s.owner.post(`/api/v1/catalog/tests/${glucose}/price`, { price: '90.10', reason: 'تغيير أسعار الموردين' })).body.price).toBe('90.10');
    const full = (await s.owner.get(`/api/v1/catalog/tests/${glucose}`)).body;
    expect(full.priceHistory.map((h: { oldPrice: string | null; newPrice: string }) => [h.oldPrice, h.newPrice])).toEqual([['80.50', '90.10'], [null, '80.50']]);
    expect(full.internalCost).toBe('20.00');
    // people without pricing do not see cost or history
    const seen = (await editor.get(`/api/v1/catalog/tests/${glucose}`)).body;
    expect(seen.internalCost).toBeNull();
    expect(seen.priceHistory).toEqual([]);
  });

  it('prices and availability per branch', async () => {
    const cbc = (await s.owner.post('/api/v1/catalog/tests', testBody('CBC', { price: '120' }))).body.id as string;
    expect((await editor.put(`/api/v1/catalog/tests/${glucose}/branches`, [{ branchId: s.branchA, isAvailable: true, priceOverride: '70' }])).body.error.code).toBe('PERMISSION_DENIED');
    const r = await s.owner.put(`/api/v1/catalog/tests/${glucose}/branches`, [
      { branchId: s.branchA, isAvailable: true, priceOverride: '70' },
      { branchId: s.branchB, isAvailable: false, priceOverride: null },
    ]);
    expect(r.status).toBe(200);
    const a = (await s.owner.get(`/api/v1/catalog/price-list?branchId=${s.branchA}`)).body;
    expect(a.tests.find((x: { code: string }) => x.code === 'GLU')).toMatchObject({ price: '70.00', branchPrice: true });
    expect(a.tests.find((x: { code: string }) => x.code === 'CBC')).toMatchObject({ price: '120.00', branchPrice: false });
    const b = (await s.owner.get(`/api/v1/catalog/price-list?branchId=${s.branchB}`)).body;
    expect(b.tests.map((x: { code: string }) => x.code)).toEqual(['CBC']);
    // turning a test off removes it from every price list
    await s.owner.patch(`/api/v1/catalog/tests/${cbc}`, { isActive: false });
    expect((await s.owner.get(`/api/v1/catalog/price-list?branchId=${s.branchB}`)).body.tests).toEqual([]);
    await s.owner.patch(`/api/v1/catalog/tests/${cbc}`, { isActive: true });
  });

  it('uses a reference range only after a second person approves it', async () => {
    const bad = await drafter.post(`/api/v1/catalog/tests/${glucose}/ranges`, { unit: 'mg/dL', low: '110', high: '70' });
    expect(bad.body.error.code).toBe('RANGE_INVALID');
    expect((await drafter.post(`/api/v1/catalog/tests/${glucose}/ranges`, { unit: 'mg/dL', low: '70', high: '100', criticalLow: '80' })).body.error.code).toBe('RANGE_INVALID');
    const d = await drafter.post(`/api/v1/catalog/tests/${glucose}/ranges`, { unit: 'mg/dL', low: '70', high: '100', criticalLow: '40', criticalHigh: '400' });
    expect(d.status).toBe(201);
    expect(d.body).toMatchObject({ status: 'DRAFT', low: '70', high: '100' });
    expect((await drafter.post(`/api/v1/catalog/ranges/${d.body.id}/approve`)).body.error.code).toBe('PERMISSION_DENIED');

    // the reviewer cannot approve their own draft
    const own = await reviewer.post(`/api/v1/catalog/tests/${glucose}/ranges`, { unit: 'mg/dL', sex: 'FEMALE', low: '65', high: '99' });
    expect((await reviewer.post(`/api/v1/catalog/ranges/${own.body.id}/approve`)).body.error.code).toBe('SAME_PERSON');

    const ok = await reviewer.post(`/api/v1/catalog/ranges/${d.body.id}/approve`);
    expect(ok.status).toBe(200);
    expect(ok.body.range.status).toBe('APPROVED');
    expect((await drafter.patch(`/api/v1/catalog/ranges/${d.body.id}`, { high: '99' })).body.error.code).toBe('RANGE_NOT_DRAFT');

    // a newer approved range for the same people replaces the old one
    const d2 = await drafter.post(`/api/v1/catalog/tests/${glucose}/ranges`, { unit: 'mg/dL', low: '70', high: '99' });
    const ok2 = await reviewer.post(`/api/v1/catalog/ranges/${d2.body.id}/approve`);
    expect(ok2.body.retired).toEqual([d.body.id]);
    const list = (await s.owner.get('/api/v1/catalog/tests')).body.find((x: { id: string }) => x.id === glucose);
    expect(list.approvedRanges).toBe(1);
    // once approved, the result type cannot change under it
    expect((await s.owner.patch(`/api/v1/catalog/tests/${glucose}`, { resultType: 'TEXT' })).body.error.code).toBe('RESULT_TYPE_LOCKED');
  });

  it('checks calculated tests and answer choices', async () => {
    expect((await s.owner.post('/api/v1/catalog/tests', testBody('CALC', { resultType: 'CALCULATED' }))).status).toBe(400);
    expect((await s.owner.post('/api/v1/catalog/tests', testBody('CALC', { resultType: 'CALCULATED', calculationFormula: '{NOPE} * 2' }))).body.error.code).toBe('FORMULA_INVALID');
    expect((await s.owner.post('/api/v1/catalog/tests', testBody('CALC', { resultType: 'CALCULATED', calculationFormula: '{GLU}; DROP' }))).body.error.code).toBe('FORMULA_INVALID');
    expect((await s.owner.post('/api/v1/catalog/tests', testBody('CALC', { resultType: 'CALCULATED', calculationFormula: '{GLU} / 18' }))).status).toBe(201);

    const grp = (await s.owner.post('/api/v1/catalog/tests', testBody('BGRP', { resultType: 'OPTION' }))).body.id as string;
    expect((await s.owner.put(`/api/v1/catalog/tests/${glucose}/options`, [{ valueAr: 'x', valueEn: 'x' }])).body.error.code).toBe('NOT_OPTION_TEST');
    const opts = await s.owner.put(`/api/v1/catalog/tests/${grp}/options`, [
      { valueAr: 'موجب', valueEn: 'Positive', isAbnormal: true },
      { valueAr: 'سالب', valueEn: 'Negative' },
    ]);
    expect(opts.body.map((o: { valueEn: string }) => o.valueEn)).toEqual(['Positive', 'Negative']);
    const kept = await s.owner.put(`/api/v1/catalog/tests/${grp}/options`, [{ id: opts.body[1].id, valueAr: 'سلبي', valueEn: 'Negative' }]);
    expect(kept.body).toEqual([{ id: opts.body[1].id, valueAr: 'سلبي', valueEn: 'Negative', isAbnormal: false }]);
    // text tests take a text normal value, not numbers
    expect((await drafter.post(`/api/v1/catalog/tests/${grp}/ranges`, { unit: '-', low: '1' })).body.error.code).toBe('RANGE_INVALID');
    expect((await drafter.post(`/api/v1/catalog/tests/${grp}/ranges`, { unit: '-', textNormal: 'سالب' })).status).toBe(201);
  });

  it('sells packages at their own price and shows the sum of the tests', async () => {
    const tests = (await s.owner.get('/api/v1/catalog/tests')).body as { id: string; code: string }[];
    const ids = ['GLU', 'CBC'].map((c) => tests.find((x) => x.code === c)!.id);
    const pkg = await s.owner.post('/api/v1/catalog/packages', { code: 'checkup', nameAr: 'فحص شامل', nameEn: 'Checkup', price: '180', testIds: ids });
    expect(pkg.status).toBe(201);
    expect(pkg.body).toMatchObject({ price: '180.00', itemsTotal: '210.10' });
    expect((await s.owner.post('/api/v1/catalog/packages', { code: 'X', nameAr: 'باقة', nameEn: 'Pkg', price: '10', testIds: [ids[0], ids[0]] })).body.error.code).toBe('TEST_DUPLICATE');
    expect((await editor.post(`/api/v1/catalog/packages/${pkg.body.id}/price`, { price: '1', reason: 'تخفيض' })).body.error.code).toBe('PERMISSION_DENIED');
    expect((await s.owner.post(`/api/v1/catalog/packages/${pkg.body.id}/price`, { price: '175.5', reason: 'عرض الشهر' })).body.price).toBe('175.50');
    expect((await s.owner.get(`/api/v1/catalog/price-list?branchId=${s.branchA}`)).body.packages[0]).toMatchObject({ code: 'CHECKUP', price: '175.50' });
  });

  it('keeps every lab to its own catalog', async () => {
    expect((await other.owner.get('/api/v1/catalog/tests')).body).toEqual([]);
    expect((await other.owner.get(`/api/v1/catalog/tests/${glucose}`)).status).toBe(404);
    expect((await other.owner.post(`/api/v1/catalog/tests/${glucose}/price`, { price: '1', reason: 'hack' })).status).toBe(404);
    expect((await other.owner.post('/api/v1/catalog/tests', { ...testBody('GLU') })).body.error.code).toBe('CATEGORY_INVALID');
    expect((await other.owner.get(`/api/v1/catalog/price-list?branchId=${s.branchA}`)).status).toBe(404);
  });
});
