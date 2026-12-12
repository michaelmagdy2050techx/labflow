import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

const labDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offsetDays * 86_400_000));

describe('inventory: stock, batches, expiry and purchase orders', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab; // has the module, separate lab
  let bare: SeededLab; // plan without inventory
  let keeper: HostClient; // INVENTORY_MANAGER of branch A
  let tech: HostClient; // TECHNICIAN of branch A: views and issues
  let manager: HostClient; // BRANCH_MANAGER of branch A: approves purchase orders
  let tube: string; // no lot tracking
  let reagent: string; // lot tracked, min 5
  let supplier: string;
  let l0: string; // expired batch
  let l2: string;
  const today = labDay();

  const enable = (lab: SeededLab) =>
    t.platformDb.tenantEntitlementOverride.create({ data: { tenantId: lab.lab.id, featureKey: 'module.inventory', enabled: true, reason: 'test' } });

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    bare = await seedLab(t);
    await enable(s);
    await enable(other);
    keeper = (await staffWith(t, s, { roleKeys: ['INVENTORY_MANAGER'], branchIds: [s.branchA] })).c;
    tech = (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchA] })).c;
    manager = (await staffWith(t, s, { roleKeys: ['BRANCH_MANAGER'], branchIds: [s.branchA] })).c;
  });
  afterAll(() => t.close());

  const stockA = async (c: HostClient = keeper, query = '') =>
    (await c.get(`/api/v1/inventory/stock?branchId=${s.branchA}${query}`)).body as { counts: Record<string, number>; items: { item: { id: string }; usable: string; expired: string; low: boolean; nearestExpiry: string | null }[] };
  const row = async (id: string, c?: HostClient) => (await stockA(c)).items.find((r) => r.item.id === id)!;

  it('is part of the plan: a lab without it cannot use it', async () => {
    const r = await bare.owner.get('/api/v1/inventory/items');
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('FEATURE_NOT_IN_PLAN');
    expect((await bare.owner.get('/api/v1/purchase-orders')).body.error.code).toBe('FEATURE_NOT_IN_PLAN');
    // the dashboard is told, so it can hide the screens
    expect((await bare.owner.get('/api/v1/me/context')).body.modules).not.toContain('module.inventory');
    expect((await s.owner.get('/api/v1/me/context')).body.modules).toContain('module.inventory');
  });

  it('keeps a catalogue of items', async () => {
    expect((await tech.post('/api/v1/inventory/items', { sku: 'X', nameAr: 'س', category: 'OTHER', unit: 'قطعة' })).body.error.code).toBe('PERMISSION_DENIED');
    const a = await keeper.post('/api/v1/inventory/items', { sku: 'TUBE-EDTA', nameAr: 'أنبوبة EDTA', category: 'COLLECTION_TUBE', unit: 'أنبوبة', minStockLevel: '100', trackBatches: false });
    expect(a.status).toBe(201);
    tube = a.body.id;
    const b = await keeper.post('/api/v1/inventory/items', { sku: 'GLU-R1', nameAr: 'كاشف جلوكوز', nameEn: 'Glucose reagent', category: 'REAGENT', unit: 'علبة', minStockLevel: '5', reorderQuantity: '10' });
    reagent = b.body.id;
    expect(b.body).toMatchObject({ minStockLevel: '5', reorderQuantity: '10', trackBatches: true });
    expect((await keeper.post('/api/v1/inventory/items', { sku: 'glu-r1', nameAr: 'تاني', category: 'REAGENT', unit: 'علبة' })).body.error.code).toBe('SKU_EXISTS');
    expect((await keeper.post('/api/v1/inventory/items', { sku: 'BAD SKU', nameAr: 'تاني', category: 'REAGENT', unit: 'علبة' })).status).toBe(400);
    expect((await keeper.post('/api/v1/inventory/items', { sku: 'Q', nameAr: 'تاني', category: 'REAGENT', unit: 'علبة', minStockLevel: '1.5555' })).status).toBe(400);
    expect((await tech.get('/api/v1/inventory/items')).body.map((i: { sku: string }) => i.sku)).toEqual(['TUBE-EDTA', 'GLU-R1']);
  });

  it('receives opening stock with lot numbers and expiry dates', async () => {
    const recv = (body: Record<string, unknown>) => keeper.post('/api/v1/inventory/receive', { branchId: s.branchA, itemId: reagent, quantity: '3', reason: 'رصيد أول المدة', ...body });
    expect((await recv({})).body.error.code).toBe('BATCH_REQUIRED');
    expect((await recv({ batchNo: 'L1', expiresAt: labDay(-1) })).body.error.code).toBe('ALREADY_EXPIRED');
    expect((await recv({ branchId: s.branchB, batchNo: 'L1' })).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await recv({ batchNo: 'L1', expiresAt: labDay(10), quantity: '0' })).status).toBe(400);
    expect((await recv({ batchNo: 'L1', expiresAt: labDay(10), unitCost: '100' })).status).toBe(201);
    expect((await recv({ batchNo: 'L1', expiresAt: labDay(11) })).body.error.code).toBe('BATCH_EXPIRY_MISMATCH');
    l2 = (await recv({ batchNo: 'L2', expiresAt: labDay(90), quantity: '4' })).body.batchId;
    l0 = (await recv({ batchNo: 'L0', expiresAt: labDay(5), quantity: '2' })).body.batchId;
    // time passes: L0 is now past its date
    await t.platformDb.inventoryBatch.update({ where: { id: l0 }, data: { expiresAt: new Date(`${labDay(-2)}T00:00:00Z`) } });
    expect((await keeper.post('/api/v1/inventory/receive', { branchId: s.branchA, itemId: tube, quantity: '500', batchNo: 'ignored', expiresAt: labDay(400), reason: 'رصيد أول المدة' })).status).toBe(201);

    const r = await row(reagent, tech);
    expect(r).toMatchObject({ usable: '7', expired: '2', low: false, nearestExpiry: labDay(10) });
    expect((await stockA()).counts).toMatchObject({ expired: 1, low: 0 });
    const tubeRow = await row(tube);
    expect(tubeRow).toMatchObject({ usable: '500', nearestExpiry: null });
  });

  it('issues the batch that expires first, never an expired one, never more than there is', async () => {
    const issue = (c: HostClient, body: Record<string, unknown>) => c.post('/api/v1/inventory/issue', { branchId: s.branchA, itemId: reagent, ...body });
    expect((await issue(tech, { quantity: '5', branchId: s.branchB })).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await issue(tech, { quantity: '1', batchId: l0 })).body.error.code).toBe('BATCH_EXPIRED');
    const r = await issue(tech, { quantity: '5', reason: 'تشغيل جهاز الكيمياء' });
    expect(r.status).toBe(200);
    expect(r.body.batches.map((b: { quantity: string }) => b.quantity)).toEqual(['3', '2']); // L1 empty first, then L2
    const big = await issue(tech, { quantity: '10' });
    expect(big.status).toBe(409);
    expect(big.body.error).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { available: '2' } });
    expect(await row(reagent)).toMatchObject({ usable: '2', low: true, nearestExpiry: labDay(90) });
  });

  it('disposes, adjusts and transfers with reasons, in the right hands', async () => {
    const dispose = (body: Record<string, unknown>) => tech.post('/api/v1/inventory/dispose', body);
    expect((await dispose({ batchId: l2, quantity: '1', type: 'EXPIRED', reason: 'منتهي' })).body.error.code).toBe('BATCH_NOT_EXPIRED');
    expect((await dispose({ batchId: l0, quantity: '2', type: 'EXPIRED', reason: 'عدى تاريخه' })).status).toBe(200);
    expect((await dispose({ batchId: l2, quantity: '1', type: 'WASTE', reason: 'العلبة اتكسرت' })).status).toBe(200);
    expect((await dispose({ batchId: l2, quantity: '1', type: 'WASTE' })).status).toBe(400); // reason required

    expect((await tech.post('/api/v1/inventory/adjust', { batchId: l2, direction: 'PLUS', quantity: '1', reason: 'جرد' })).body.error.code).toBe('PERMISSION_DENIED');
    expect((await keeper.post('/api/v1/inventory/adjust', { batchId: l2, direction: 'MINUS', quantity: '5', reason: 'جرد آخر الشهر' })).body.error.code).toBe('INSUFFICIENT_STOCK');
    expect((await keeper.post('/api/v1/inventory/adjust', { batchId: l2, direction: 'PLUS', quantity: '0.5', reason: 'جرد آخر الشهر' })).status).toBe(200);

    const tubeBatch = (await keeper.get(`/api/v1/inventory/items/${tube}?branchId=${s.branchA}`)).body.batches[0];
    expect(tubeBatch).toMatchObject({ batchNo: null, expiresAt: null, quantity: '500' });
    expect((await keeper.post('/api/v1/inventory/transfer', { batchId: tubeBatch.id, toBranchId: s.branchA, quantity: '10' })).body.error.code).toBe('SAME_BRANCH');
    expect((await keeper.post('/api/v1/inventory/transfer', { batchId: tubeBatch.id, toBranchId: s.branchB, quantity: '600' })).body.error.code).toBe('INSUFFICIENT_STOCK');
    expect((await keeper.post('/api/v1/inventory/transfer', { batchId: tubeBatch.id, toBranchId: s.branchB, quantity: '100', reason: 'الفرع التاني خلص' })).status).toBe(200);
    expect((await keeper.get(`/api/v1/inventory/stock?branchId=${s.branchB}`)).body.error.code).toBe('OUT_OF_SCOPE');
    const b = (await s.owner.get(`/api/v1/inventory/stock?branchId=${s.branchB}`)).body.items.find((r: { item: { id: string } }) => r.item.id === tube);
    expect(b).toMatchObject({ usable: '100', low: false });

    // the ledger adds up to the stock
    const item = (await keeper.get(`/api/v1/inventory/items/${reagent}?branchId=${s.branchA}`)).body;
    expect(item.usable).toBe('1.5');
    const signed = item.movements.reduce((n: number, m: { type: string; quantity: string }) => n + (['RECEIPT', 'TRANSFER_IN', 'ADJUSTMENT_PLUS'].includes(m.type) ? 1 : -1) * Number(m.quantity) * 1000, 0) / 1000;
    expect(signed).toBe(1.5);
    expect(item.movements[0]).toMatchObject({ type: 'ADJUSTMENT_PLUS', reason: 'جرد آخر الشهر' });
    const mv = (await tech.get(`/api/v1/inventory/movements?branchId=${s.branchA}&type=ISSUE`)).body;
    expect(mv.total).toBe(2);
    expect(mv.items[0].actor).toBeTruthy();
  });

  it('raises alerts for low stock and expiry', async () => {
    const a = (await keeper.get('/api/v1/inventory/alerts')).body;
    expect(a.branches.map((b: { branch: { id: string } }) => b.branch.id)).toEqual([s.branchA]);
    expect(a.branches[0].low.map((l: { item: { sku: string }; usable: string }) => [l.item.sku, l.usable])).toEqual([['GLU-R1', '1.5']]);
    expect(a.branches[0].expiring).toEqual([]); // L0 was disposed, L2 is far
    const owner = (await s.owner.get('/api/v1/inventory/alerts?days=120')).body;
    expect(owner.branches).toHaveLength(2);
    expect(owner.branches[0].expiring.map((x: { batchNo: string }) => x.batchNo)).toEqual(['L2']);
  });

  it('runs purchase orders: two people, partial receipt into lots, then billed once as an expense', async () => {
    supplier = (await s.owner.post('/api/v1/suppliers', { name: 'شركة المستلزمات' })).body.id;
    const order = { branchId: s.branchA, supplierId: supplier, lines: [{ itemId: reagent, quantity: '10', unitCost: '120.50' }, { itemId: tube, quantity: '200', unitCost: '1.25' }] };
    expect((await tech.post('/api/v1/purchase-orders', order)).body.error.code).toBe('PERMISSION_DENIED');
    expect((await keeper.post('/api/v1/purchase-orders', { ...order, lines: [order.lines[0], order.lines[0]] })).status).toBe(400);
    expect((await keeper.post('/api/v1/purchase-orders', { ...order, branchId: s.branchB })).body.error.code).toBe('OUT_OF_SCOPE');
    const c = await keeper.post('/api/v1/purchase-orders', { ...order, lines: [order.lines[0]] });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ status: 'DRAFT', total: '1205.00' });
    expect(c.body.poNo).toMatch(/^PO-\d{4}-00001$/);
    const id = c.body.id;
    const edited = await keeper.put(`/api/v1/purchase-orders/${id}`, { supplierId: supplier, expectedAt: labDay(3), lines: order.lines });
    expect(edited.body).toMatchObject({ total: '1455.00', expectedAt: labDay(3) });
    const recvLine = (lineId: string, quantity: string, extra: Record<string, unknown> = {}) => ({ lineId, quantity, ...extra });
    const [rl, tl] = edited.body.lines as { id: string }[];
    expect((await keeper.post(`/api/v1/purchase-orders/${id}/receive`, { lines: [recvLine(rl!.id, '1', { batchNo: 'P1', expiresAt: labDay(200) })] })).body.error.code).toBe('PO_NOT_RECEIVABLE');
    expect((await manager.post(`/api/v1/purchase-orders/${id}/approve`)).body.error.code).toBe('PO_NOT_SUBMITTED');
    expect((await keeper.post(`/api/v1/purchase-orders/${id}/submit`)).body.status).toBe('SUBMITTED');
    expect((await keeper.put(`/api/v1/purchase-orders/${id}`, { supplierId: supplier, lines: order.lines })).body.error.code).toBe('PO_NOT_DRAFT');
    expect((await keeper.post(`/api/v1/purchase-orders/${id}/approve`)).body.error.code).toBe('PERMISSION_DENIED');

    // the owner may approve, but not an order of their own
    const own = (await s.owner.post('/api/v1/purchase-orders', order)).body.id;
    await s.owner.post(`/api/v1/purchase-orders/${own}/submit`);
    expect((await s.owner.post(`/api/v1/purchase-orders/${own}/approve`)).body.error.code).toBe('SELF_APPROVAL');
    expect((await manager.post(`/api/v1/purchase-orders/${own}/cancel`, { reason: 'اتكرر بالغلط' })).body.status).toBe('CANCELLED');

    const ok = await manager.post(`/api/v1/purchase-orders/${id}/approve`);
    expect(ok.body).toMatchObject({ status: 'APPROVED', approvedBy: { fullNameAr: expect.any(String) } });

    const part = await keeper.post(`/api/v1/purchase-orders/${id}/receive`, { lines: [recvLine(rl!.id, '6', { batchNo: 'P1', expiresAt: labDay(200) })] });
    expect(part.body).toMatchObject({ status: 'PARTIALLY_RECEIVED', receivedValue: '723.00' });
    const over = await keeper.post(`/api/v1/purchase-orders/${id}/receive`, { lines: [recvLine(rl!.id, '5', { batchNo: 'P1', expiresAt: labDay(200) })] });
    expect(over.body.error).toMatchObject({ code: 'OVER_RECEIPT', details: { remaining: '4' } });
    expect((await keeper.post(`/api/v1/purchase-orders/${id}/bill`, { categoryId: '00000000-0000-7000-8000-000000000000' })).body.error.code).toBe('PO_NOT_RECEIVED');
    const full = await keeper.post(`/api/v1/purchase-orders/${id}/receive`, { lines: [recvLine(rl!.id, '4', { batchNo: 'P1', expiresAt: labDay(200) }), recvLine(tl!.id, '200')] });
    expect(full.body).toMatchObject({ status: 'RECEIVED', receivedValue: '1455.00' });
    expect((await manager.post(`/api/v1/purchase-orders/${id}/cancel`, { reason: 'خلاص' })).body.error.code).toBe('PO_HAS_RECEIPTS');

    expect(await row(reagent)).toMatchObject({ usable: '11.5', low: false });
    expect(await row(tube)).toMatchObject({ usable: '600' });
    const receipt = (await keeper.get(`/api/v1/inventory/movements?branchId=${s.branchA}&itemId=${reagent}&type=RECEIPT`)).body.items[0];
    expect(receipt).toMatchObject({ quantity: '4', unitCost: '120.50', refType: 'PURCHASE_ORDER', refId: id });

    const cat = (await s.owner.post('/api/v1/expense-categories', { nameAr: 'مستلزمات معمل' })).body.id;
    const bill = await keeper.post(`/api/v1/purchase-orders/${id}/bill`, { categoryId: cat });
    expect(bill.status).toBe(201);
    expect(bill.body).toMatchObject({ amount: '1455.00', status: 'SUBMITTED' });
    expect((await keeper.post(`/api/v1/purchase-orders/${id}/bill`, { categoryId: cat })).body.error.code).toBe('PO_ALREADY_BILLED');
    const e = (await s.owner.get(`/api/v1/expenses/${bill.body.id}`)).body;
    expect(e).toMatchObject({ supplier: { id: supplier }, purchaseOrder: { id }, amount: '1455.00' });
    // the supplier's statement now shows it waiting for approval
    expect((await s.owner.get(`/api/v1/suppliers/${supplier}`)).body.pending).toBe('1455.00');
    expect((await keeper.get(`/api/v1/purchase-orders/${id}`)).body.expense).toMatchObject({ id: bill.body.id });
    const list = (await keeper.get('/api/v1/purchase-orders?status=RECEIVED')).body;
    expect(list.items.map((x: { id: string }) => x.id)).toEqual([id]);
    expect(list.counts).toMatchObject({ RECEIVED: 1, CANCELLED: 1 });
  });

  it('keeps stock inside its own lab and never below zero', async () => {
    const item = (await keeper.get(`/api/v1/inventory/items/${reagent}?branchId=${s.branchA}`)).body;
    expect((await other.owner.get(`/api/v1/inventory/items/${reagent}?branchId=${other.branchA}`)).status).toBe(404);
    expect((await other.owner.post('/api/v1/inventory/issue', { branchId: other.branchA, itemId: reagent, quantity: '1' })).body.error.code).toBe('ITEM_INVALID');
    expect((await other.owner.post('/api/v1/inventory/dispose', { batchId: item.batches[0].id, quantity: '1', type: 'WASTE', reason: 'x' })).status).toBe(404);
    expect((await other.owner.get('/api/v1/inventory/items')).body).toEqual([]);
    expect((await other.owner.get('/api/v1/purchase-orders')).body.items).toEqual([]);
    // even a direct write cannot take a batch below zero
    await expect(t.platformDb.inventoryBatch.update({ where: { id: item.batches[0].id }, data: { quantityOnHand: '-1' } })).rejects.toThrow();
  });
});
