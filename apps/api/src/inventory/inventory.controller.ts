import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Amount, moneyOrNull } from '../common/money.js';
import { PageQuery } from '../common/pagination.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { RequireFeature } from '../entitlements/entitlements.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { asDate, batchFor, day, dayOf, GENERAL_BATCH, labToday, lockBatch, put, qty, Qty, record, storeOf, take } from './stock.js';

export const VIEW = 'inventory.view';
export const MANAGE = 'inventory.manage';
export const MOVE = 'inventory.move';

const CATEGORIES = ['REAGENT', 'COLLECTION_TUBE', 'MEDICAL_SUPPLY', 'PPE', 'CONSUMABLE', 'CONTROL_MATERIAL', 'OTHER'] as const;
const text = (max: number) => z.string().trim().min(1, 'مطلوب').max(max);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);
const Level = z
  .string()
  .trim()
  .regex(/^\d{1,11}(\.\d{1,3})?$/, 'رقم بحد أقصى 3 خانات عشرية')
  .transform((v) => new Decimal(v).toFixed(3));

const ItemBody = z
  .object({
    sku: z.string().trim().min(1, 'مطلوب').max(40).regex(/^[A-Za-z0-9._-]+$/, 'الكود حروف إنجليزي وأرقام و . _ - بس'),
    nameAr: text(120),
    nameEn: optText(120),
    category: z.enum(CATEGORIES),
    unit: text(30),
    minStockLevel: Level.default('0'),
    reorderQuantity: Level.nullable().optional().default(null),
    trackBatches: z.boolean().default(true),
  })
  .strict()
  .refine((b) => b.reorderQuantity === null || new Decimal(b.reorderQuantity).gt(0), { message: 'كمية إعادة الطلب لازم تكون أكبر من صفر', path: ['reorderQuantity'] });
const ItemPatch = z
  .object({
    nameAr: text(120).optional(),
    nameEn: optText(120),
    category: z.enum(CATEGORIES).optional(),
    unit: text(30).optional(),
    minStockLevel: Level.optional(),
    reorderQuantity: Level.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
const ItemsQuery = z.object({ q: z.string().trim().max(80).optional(), active: z.enum(['1', '0', 'all']).default('1') });
const StockQuery = z.object({
  branchId: z.uuid(),
  q: z.string().trim().max(80).optional(),
  category: z.enum(CATEGORIES).optional(),
  show: z.enum(['all', 'low', 'expiring', 'expired']).default('all'),
  days: z.coerce.number().int().min(1).max(365).default(30),
});
const BranchQuery = z.object({ branchId: z.uuid() });
const ReceiveBody = z
  .object({
    branchId: z.uuid(),
    itemId: z.uuid(),
    quantity: Qty,
    batchNo: optText(60),
    expiresAt: day.nullable().optional().default(null),
    unitCost: Amount.nullable().optional().default(null),
    supplierId: z.uuid().nullable().optional().default(null),
    reason: text(300),
  })
  .strict();
const IssueBody = z.object({ branchId: z.uuid(), itemId: z.uuid(), quantity: Qty, batchId: z.uuid().nullable().optional().default(null), reason: optText(300) }).strict();
const DisposeBody = z.object({ batchId: z.uuid(), quantity: Qty, type: z.enum(['WASTE', 'EXPIRED']), reason: text(300) }).strict();
const AdjustBody = z.object({ batchId: z.uuid(), direction: z.enum(['PLUS', 'MINUS']), quantity: Qty, reason: z.string().trim().min(3, 'اكتب سبب التسوية').max(300) }).strict();
const TransferBody = z.object({ batchId: z.uuid(), toBranchId: z.uuid(), quantity: Qty, reason: optText(300) }).strict();
const MovementsQuery = PageQuery.extend({
  branchId: z.uuid(),
  itemId: z.uuid().optional(),
  type: z.enum(['RECEIPT', 'ISSUE', 'TRANSFER_OUT', 'TRANSFER_IN', 'ADJUSTMENT_PLUS', 'ADJUSTMENT_MINUS', 'WASTE', 'EXPIRED', 'RETURN_TO_SUPPLIER']).optional(),
});
const AlertsQuery = z.object({ branchId: z.uuid().optional(), days: z.coerce.number().int().min(1).max(365).default(30) });

const itemSelect = {
  id: true, sku: true, nameAr: true, nameEn: true, category: true, unit: true, minStockLevel: true, reorderQuantity: true, trackBatches: true, isActive: true,
} satisfies Prisma.InventoryItemSelect;
type ItemRow = Prisma.InventoryItemGetPayload<{ select: typeof itemSelect }>;
const itemOut = (i: ItemRow) => ({ ...i, minStockLevel: qty(i.minStockLevel), reorderQuantity: i.reorderQuantity == null ? null : qty(i.reorderQuantity) });

const batchSelect = {
  id: true, itemId: true, warehouseId: true, batchNo: true, expiresAt: true, quantityOnHand: true, unitCost: true, receivedAt: true,
  supplier: { select: { id: true, name: true } },
  warehouse: { select: { branchId: true } },
} satisfies Prisma.InventoryBatchSelect;
type BatchRow = Prisma.InventoryBatchGetPayload<{ select: typeof batchSelect }>;
const batchOut = (b: BatchRow, today: string) => ({
  id: b.id,
  batchNo: b.batchNo === GENERAL_BATCH ? null : b.batchNo,
  expiresAt: dayOf(b.expiresAt),
  expired: !!b.expiresAt && dayOf(b.expiresAt)! < today,
  quantity: qty(b.quantityOnHand),
  unitCost: moneyOrNull(b.unitCost),
  receivedAt: b.receivedAt,
  supplier: b.supplier,
  branchId: b.warehouse.branchId,
});

const movementSelect = {
  id: true, type: true, quantity: true, unitCost: true, refType: true, refId: true, reason: true, at: true,
  item: { select: { id: true, sku: true, nameAr: true, unit: true } },
  batch: { select: { batchNo: true, expiresAt: true } },
  actor: { select: { id: true, fullNameAr: true } },
} satisfies Prisma.InventoryMovementSelect;
type MovementRow = Prisma.InventoryMovementGetPayload<{ select: typeof movementSelect }>;
const movementOut = (m: MovementRow) => ({
  ...m,
  quantity: qty(m.quantity),
  unitCost: moneyOrNull(m.unitCost),
  batch: m.batch ? { batchNo: m.batch.batchNo === GENERAL_BATCH ? null : m.batch.batchNo, expiresAt: dayOf(m.batch.expiresAt) } : null,
});

const addDays = (d: string, n: number) => new Date(asDate(d).getTime() + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The lab's stock: a catalogue of items (lab-wide), and per branch a store holding batches with lot numbers
 * and expiry dates. Every change is a movement in an append-only ledger, written in the same transaction
 * that changes the batch, and stock never goes below zero (locked rows + a database CHECK). Issues take the
 * batch that expires first and never an expired one.
 */
@ApiTags('inventory')
@TenantRoute()
@RequireFeature('module.inventory')
@Controller('v1/inventory')
export class InventoryController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- items

  @Get('items')
  @RequirePermission(VIEW, 'inventory.purchase')
  async items(@CurrentStaff() p: StaffPrincipal, @Query(new ZodPipe(ItemsQuery)) q: z.output<typeof ItemsQuery>) {
    return this.db.read(p.tenantId, async (db) => {
      const rows = await db.inventoryItem.findMany({
        where: {
          ...(q.active === 'all' ? {} : { isActive: q.active === '1' }),
          ...(q.q ? { OR: [{ nameAr: { contains: q.q, mode: 'insensitive' } }, { nameEn: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }] } : {}),
        },
        orderBy: [{ isActive: 'desc' }, { nameAr: 'asc' }],
        take: 1000,
        select: itemSelect,
      });
      return rows.map(itemOut);
    });
  }

  @Post('items')
  @RequirePermission(MANAGE)
  async createItem(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(ItemBody)) b: z.output<typeof ItemBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      if (await db.inventoryItem.count({ where: { sku: { equals: b.sku, mode: 'insensitive' } } })) throw AppError.conflict('SKU_EXISTS', 'فيه صنف بنفس الكود.');
      const i = await db.inventoryItem.create({ data: { tenantId: p.tenantId, ...b, nameEn: b.nameEn ?? b.nameAr }, select: itemSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'inventory.item_create', entityType: 'InventoryItem', entityId: i.id, metadata: { sku: i.sku }, meta }, db);
      return itemOut(i);
    });
  }

  /** Lot tracking cannot be switched once the item has batches, so existing stock never loses its lot numbers. */
  @Patch('items/:id')
  @RequirePermission(MANAGE)
  async updateItem(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ItemPatch)) b: z.output<typeof ItemPatch>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      if (!(await db.inventoryItem.count({ where: { id } }))) throw AppError.notFound();
      if (b.reorderQuantity && !new Decimal(b.reorderQuantity).gt(0)) throw AppError.badRequest('VALIDATION_FAILED', 'كمية إعادة الطلب لازم تكون أكبر من صفر');
      const data = Object.fromEntries(Object.entries(b).filter(([k, v]) => v !== undefined && !(k === 'nameEn' && v === null)));
      const i = await db.inventoryItem.update({ where: { id }, data, select: itemSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'inventory.item_update', entityType: 'InventoryItem', entityId: id, metadata: { fields: Object.keys(data) }, meta }, db);
      return itemOut(i);
    });
  }

  // ---------------------------------------------------------------- stock

  /** One branch's store: usable and expired quantities per item, the nearest expiry, and the low-stock flag. */
  @Get('stock')
  @RequirePermission(VIEW)
  async stock(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(StockQuery)) q: z.output<typeof StockQuery>) {
    seesBranch(a, q.branchId);
    return this.db.read(p.tenantId, async (db) => {
      const today = await labToday(db);
      const soon = addDays(today, q.days);
      const items = await db.inventoryItem.findMany({
        where: {
          ...(q.category ? { category: q.category } : {}),
          ...(q.q ? { OR: [{ nameAr: { contains: q.q, mode: 'insensitive' } }, { nameEn: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }] } : {}),
        },
        orderBy: { nameAr: 'asc' },
        take: 1000,
        select: itemSelect,
      });
      const rows = await stockOf(db, q.branchId, items.map((i) => i.id), today, soon);
      const list = items
        .map((i) => {
          const s = rows.get(i.id) ?? { usable: new Decimal(0), expired: new Decimal(0), expiring: new Decimal(0), nearestExpiry: null, batches: 0 };
          const min = new Decimal(i.minStockLevel.toString());
          return {
            item: itemOut(i),
            usable: s.usable.toString(),
            expired: s.expired.toString(),
            expiringSoon: s.expiring.toString(),
            nearestExpiry: s.nearestExpiry,
            batches: s.batches,
            low: i.isActive && min.gt(0) && s.usable.lt(min),
          };
        })
        .filter((r) => r.item.isActive || r.batches > 0);
      const shown = list.filter((r) => q.show === 'all' || (q.show === 'low' && r.low) || (q.show === 'expiring' && r.expiringSoon !== '0') || (q.show === 'expired' && r.expired !== '0'));
      return {
        today,
        days: q.days,
        counts: { all: list.length, low: list.filter((r) => r.low).length, expiring: list.filter((r) => r.expiringSoon !== '0').length, expired: list.filter((r) => r.expired !== '0').length },
        items: shown,
      };
    });
  }

  /** One item in one branch: its batches with stock and the latest movements there. */
  @Get('items/:id')
  @RequirePermission(VIEW)
  async item(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(BranchQuery)) q: z.output<typeof BranchQuery>) {
    seesBranch(a, q.branchId);
    return this.db.read(p.tenantId, async (db) => {
      const i = await db.inventoryItem.findUnique({ where: { id }, select: itemSelect });
      if (!i) throw AppError.notFound();
      const today = await labToday(db);
      const [batches, movements] = await Promise.all([
        db.inventoryBatch.findMany({
          where: { itemId: id, warehouse: { branchId: q.branchId }, quantityOnHand: { gt: 0 } },
          orderBy: [{ expiresAt: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }],
          select: batchSelect,
        }),
        db.inventoryMovement.findMany({ where: { itemId: id, warehouse: { branchId: q.branchId } }, orderBy: { at: 'desc' }, take: 100, select: movementSelect }),
      ]);
      const out = batches.map((b) => batchOut(b, today));
      const usable = out.filter((b) => !b.expired).reduce((s, b) => s.plus(b.quantity), new Decimal(0));
      return {
        item: itemOut(i),
        today,
        usable: usable.toString(),
        low: i.isActive && new Decimal(i.minStockLevel.toString()).gt(0) && usable.lt(i.minStockLevel.toString()),
        batches: out,
        movements: movements.map(movementOut),
      };
    });
  }

  /** Stock that arrives without a purchase order: the opening balance, a donation, a sample from a supplier. */
  @Post('receive')
  @RequirePermission(MANAGE)
  async receive(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(ReceiveBody)) b: z.output<typeof ReceiveBody>, @Meta() meta: RequestMeta) {
    if (!can(a, MANAGE, b.branchId)) throw outOfScope();
    return this.db.tx(p.tenantId, async (db) => {
      const item = await activeItem(db, b.itemId);
      if (b.supplierId && !(await db.supplier.count({ where: { id: b.supplierId, isActive: true } }))) throw AppError.badRequest('SUPPLIER_INVALID', 'المورد مش موجود أو موقوف.');
      const today = await labToday(db);
      const warehouseId = await storeOf(db, p.tenantId, b.branchId);
      const expiresAt = item.trackBatches ? b.expiresAt : null;
      const batchNo = batchFor(item, b.batchNo, expiresAt, today);
      const batchId = await put(db, { tenantId: p.tenantId, itemId: item.id, warehouseId, batchNo, expiresAt, quantity: b.quantity, unitCost: b.unitCost, supplierId: b.supplierId });
      const m = await record(db, { tenantId: p.tenantId, itemId: item.id, batchId, warehouseId, type: 'RECEIPT', quantity: b.quantity, unitCost: b.unitCost, reason: b.reason, actorId: p.userId });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'inventory.receive', entityType: 'InventoryMovement', entityId: m.id, metadata: { itemId: item.id, branchId: b.branchId, quantity: b.quantity, batchNo }, meta }, db);
      return { movementId: m.id, batchId };
    });
  }

  /**
   * Issues stock for use. Without a batch it takes from the batch that expires first (FEFO), spreading over
   * several batches when needed; expired batches are never issued.
   */
  @Post('issue')
  @HttpCode(200)
  @RequirePermission(MOVE)
  async issue(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(IssueBody)) b: z.output<typeof IssueBody>, @Meta() meta: RequestMeta) {
    if (!can(a, MOVE, b.branchId)) throw outOfScope();
    return this.db.tx(p.tenantId, async (db) => {
      const item = await activeItem(db, b.itemId);
      const today = await labToday(db);
      const warehouseId = await storeOf(db, p.tenantId, b.branchId);
      const ids = b.batchId
        ? [b.batchId]
        : (
            await db.$queryRaw<{ id: string }[]>`
              SELECT "id" FROM "InventoryBatch"
              WHERE "itemId" = ${item.id}::uuid AND "warehouseId" = ${warehouseId}::uuid AND "quantityOnHand" > 0
                AND ("expiresAt" IS NULL OR "expiresAt" >= ${today}::date)
              ORDER BY "expiresAt" ASC NULLS LAST, "receivedAt" ASC
              FOR UPDATE`
          ).map((r) => r.id);
      if (b.batchId) await lockBatch(db, b.batchId);
      const batches = await db.inventoryBatch.findMany({ where: { id: { in: ids } }, select: batchSelect });
      const ordered = ids.map((id) => batches.find((x) => x.id === id)).filter((x): x is BatchRow => !!x);
      if (b.batchId) {
        const one = ordered[0];
        if (!one || one.itemId !== item.id || one.warehouseId !== warehouseId) throw AppError.notFound('BATCH_NOT_FOUND', 'الدفعة دي مش موجودة في مخزن الفرع ده.');
        if (one.expiresAt && dayOf(one.expiresAt)! < today) throw AppError.conflict('BATCH_EXPIRED', 'الدفعة دي منتهية الصلاحية. مينفعش تتصرف للاستخدام، سجّلها كمنتهي.');
      }
      const available = ordered.reduce((s, x) => s.plus(x.quantityOnHand.toString()), new Decimal(0));
      if (available.lt(b.quantity)) {
        throw AppError.conflict('INSUFFICIENT_STOCK', `الكمية الصالحة الموجودة ${available.toString()} ${item.unit} بس.`, { available: available.toString() });
      }
      let left = new Decimal(b.quantity);
      const used: { batchId: string; quantity: string }[] = [];
      for (const x of ordered) {
        if (left.lte(0)) break;
        const n = Decimal.min(left, x.quantityOnHand.toString()).toFixed(3);
        if (new Decimal(n).lte(0)) continue;
        await take(db, x, n);
        await record(db, { tenantId: p.tenantId, itemId: item.id, batchId: x.id, warehouseId, type: 'ISSUE', quantity: n, unitCost: x.unitCost?.toString() ?? null, reason: b.reason, actorId: p.userId });
        used.push({ batchId: x.id, quantity: qty(n) });
        left = left.minus(n);
      }
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'inventory.issue', entityType: 'InventoryItem', entityId: item.id, metadata: { branchId: b.branchId, quantity: b.quantity, batches: used }, meta }, db);
      return { batches: used };
    });
  }

  /** Throws away stock: damaged or wasted (WASTE), or past its expiry date (EXPIRED, only for expired batches). */
  @Post('dispose')
  @HttpCode(200)
  @RequirePermission(MOVE)
  async dispose(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(DisposeBody)) b: z.output<typeof DisposeBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const x = await lockedBatch(db, a, b.batchId, MOVE);
      const today = await labToday(db);
      if (b.type === 'EXPIRED' && !(x.expiresAt && dayOf(x.expiresAt)! < today)) throw AppError.conflict('BATCH_NOT_EXPIRED', 'الدفعة دي لسه صالحة. لو هتترمي سجّلها كهالك.');
      await take(db, x, b.quantity);
      const m = await record(db, { tenantId: p.tenantId, itemId: x.itemId, batchId: x.id, warehouseId: x.warehouseId, type: b.type, quantity: b.quantity, unitCost: x.unitCost?.toString() ?? null, reason: b.reason, actorId: p.userId });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: `inventory.${b.type.toLowerCase()}`, entityType: 'InventoryMovement', entityId: m.id, metadata: { batchId: x.id, quantity: b.quantity, reason: b.reason }, meta }, db);
      return { movementId: m.id };
    });
  }

  /** Stocktake correction of one batch, up or down, always with a reason. */
  @Post('adjust')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  async adjust(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(AdjustBody)) b: z.output<typeof AdjustBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const x = await lockedBatch(db, a, b.batchId, MANAGE);
      if (b.direction === 'MINUS') await take(db, x, b.quantity);
      else await db.inventoryBatch.update({ where: { id: x.id }, data: { quantityOnHand: { increment: b.quantity } } });
      const type = b.direction === 'PLUS' ? 'ADJUSTMENT_PLUS' : 'ADJUSTMENT_MINUS';
      const m = await record(db, { tenantId: p.tenantId, itemId: x.itemId, batchId: x.id, warehouseId: x.warehouseId, type, quantity: b.quantity, unitCost: x.unitCost?.toString() ?? null, reason: b.reason, actorId: p.userId });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'inventory.adjust', entityType: 'InventoryMovement', entityId: m.id, metadata: { batchId: x.id, direction: b.direction, quantity: b.quantity, reason: b.reason }, meta }, db);
      return { movementId: m.id };
    });
  }

  /** Moves part of a batch to another branch's store, keeping its lot number, expiry and cost. */
  @Post('transfer')
  @HttpCode(200)
  @RequirePermission(MOVE)
  async transfer(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(TransferBody)) b: z.output<typeof TransferBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const x = await lockedBatch(db, a, b.batchId, MOVE);
      if (x.warehouse.branchId === b.toBranchId) throw AppError.badRequest('SAME_BRANCH', 'اختار فرع تاني غير الفرع اللي فيه الدفعة.');
      const today = await labToday(db);
      if (x.expiresAt && dayOf(x.expiresAt)! < today) throw AppError.conflict('BATCH_EXPIRED', 'الدفعة دي منتهية الصلاحية، مينفعش تتحول لفرع تاني.');
      const to = await storeOf(db, p.tenantId, b.toBranchId);
      await take(db, x, b.quantity);
      const refId = randomUUID();
      const cost = x.unitCost?.toString() ?? null;
      await record(db, { tenantId: p.tenantId, itemId: x.itemId, batchId: x.id, warehouseId: x.warehouseId, type: 'TRANSFER_OUT', quantity: b.quantity, unitCost: cost, refType: 'TRANSFER', refId, reason: b.reason, actorId: p.userId });
      const inId = await put(db, { tenantId: p.tenantId, itemId: x.itemId, warehouseId: to, batchNo: x.batchNo, expiresAt: dayOf(x.expiresAt), quantity: b.quantity, unitCost: cost, supplierId: x.supplier?.id ?? null });
      await record(db, { tenantId: p.tenantId, itemId: x.itemId, batchId: inId, warehouseId: to, type: 'TRANSFER_IN', quantity: b.quantity, unitCost: cost, refType: 'TRANSFER', refId, reason: b.reason, actorId: p.userId });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'inventory.transfer', entityType: 'InventoryBatch', entityId: x.id, metadata: { from: x.warehouse.branchId, to: b.toBranchId, quantity: b.quantity, refId }, meta }, db);
      return { transferId: refId, toBatchId: inId };
    });
  }

  @Get('movements')
  @RequirePermission(VIEW)
  async movements(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(MovementsQuery)) q: z.output<typeof MovementsQuery>) {
    seesBranch(a, q.branchId);
    return this.db.read(p.tenantId, async (db) => {
      const where: Prisma.InventoryMovementWhereInput = { warehouse: { branchId: q.branchId }, ...(q.itemId ? { itemId: q.itemId } : {}), ...(q.type ? { type: q.type } : {}) };
      const [rows, total] = await Promise.all([
        db.inventoryMovement.findMany({ where, orderBy: { at: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: movementSelect }),
        db.inventoryMovement.count({ where }),
      ]);
      return { items: rows.map(movementOut), page: q.page, pageSize: q.pageSize, total };
    });
  }

  /** What needs attention in the caller's branches: items below their minimum, batches expiring soon or expired. */
  @Get('alerts')
  @RequirePermission(VIEW)
  async alerts(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(AlertsQuery)) q: z.output<typeof AlertsQuery>) {
    if (q.branchId) seesBranch(a, q.branchId);
    const scope = q.branchId ? [q.branchId] : branchesWith(a, VIEW);
    return this.db.read(p.tenantId, async (db) => {
      const today = await labToday(db);
      const soon = addDays(today, q.days);
      const branches = await db.branch.findMany({ where: { isActive: true, ...(scope === 'all' ? {} : { id: { in: scope } }) }, orderBy: { createdAt: 'asc' }, select: { id: true, nameAr: true } });
      const items = await db.inventoryItem.findMany({ where: { isActive: true }, select: itemSelect });
      const out = [];
      for (const br of branches) {
        const s = await stockOf(db, br.id, items.map((i) => i.id), today, soon);
        const low = items
          .filter((i) => new Decimal(i.minStockLevel.toString()).gt(0) && (s.get(i.id)?.usable ?? new Decimal(0)).lt(i.minStockLevel.toString()))
          .map((i) => ({ item: itemOut(i), usable: (s.get(i.id)?.usable ?? new Decimal(0)).toString() }));
        const expiring = await db.inventoryBatch.findMany({
          where: { warehouse: { branchId: br.id }, quantityOnHand: { gt: 0 }, expiresAt: { lte: asDate(soon) } },
          orderBy: { expiresAt: 'asc' },
          take: 200,
          select: { ...batchSelect, item: { select: { id: true, sku: true, nameAr: true, unit: true } } },
        });
        out.push({
          branch: br,
          low,
          expiring: expiring.map((x) => ({ ...batchOut(x, today), item: x.item })),
        });
      }
      return { today, days: q.days, branches: out, total: out.reduce((n, b) => n + b.low.length + b.expiring.length, 0) };
    });
  }
}

const outOfScope = () => AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشتغل على مخزن الفرع ده.');

function seesBranch(a: Access, branchId: string) {
  if (!can(a, VIEW, branchId)) throw outOfScope();
}

async function activeItem(db: TenantClient, id: string) {
  const i = await db.inventoryItem.findUnique({ where: { id }, select: { id: true, trackBatches: true, isActive: true, unit: true } });
  if (!i) throw AppError.badRequest('ITEM_INVALID', 'الصنف مش موجود.');
  if (!i.isActive) throw AppError.badRequest('ITEM_INACTIVE', 'الصنف ده موقوف.');
  return i;
}

/** Locks the batch and checks the caller holds `perm` in its branch (not found otherwise, so ids do not leak). */
async function lockedBatch(db: TenantClient, a: Access, id: string, perm: string): Promise<BatchRow> {
  await lockBatch(db, id);
  const x = await db.inventoryBatch.findUnique({ where: { id }, select: batchSelect });
  if (!x || !can(a, VIEW, x.warehouse.branchId)) throw AppError.notFound('BATCH_NOT_FOUND', 'الدفعة دي مش موجودة.');
  if (!can(a, perm, x.warehouse.branchId)) throw outOfScope();
  return x;
}

interface ItemStock {
  usable: Decimal;
  expired: Decimal;
  expiring: Decimal;
  nearestExpiry: string | null;
  batches: number;
}

/** Per-item stock in a branch's stores, split by expiry. */
async function stockOf(db: TenantClient, branchId: string, itemIds: string[], today: string, soon: string): Promise<Map<string, ItemStock>> {
  const map = new Map<string, ItemStock>();
  if (itemIds.length === 0) return map;
  const rows = await db.$queryRaw<{ itemId: string; usable: string; expired: string; expiring: string; nearest: Date | null; batches: bigint }[]>`
    SELECT b."itemId",
      COALESCE(SUM(b."quantityOnHand") FILTER (WHERE b."expiresAt" IS NULL OR b."expiresAt" >= ${today}::date), 0)::text AS "usable",
      COALESCE(SUM(b."quantityOnHand") FILTER (WHERE b."expiresAt" < ${today}::date), 0)::text AS "expired",
      COALESCE(SUM(b."quantityOnHand") FILTER (WHERE b."expiresAt" >= ${today}::date AND b."expiresAt" <= ${soon}::date), 0)::text AS "expiring",
      MIN(b."expiresAt") FILTER (WHERE b."expiresAt" >= ${today}::date) AS "nearest",
      COUNT(*) AS "batches"
    FROM "InventoryBatch" b
    JOIN "Warehouse" w ON w."id" = b."warehouseId"
    WHERE w."branchId" = ${branchId}::uuid AND b."quantityOnHand" > 0 AND b."itemId" IN (${Prisma.join(itemIds.map((i) => Prisma.sql`${i}::uuid`))})
    GROUP BY b."itemId"`;
  for (const r of rows) {
    map.set(r.itemId, { usable: new Decimal(r.usable), expired: new Decimal(r.expired), expiring: new Decimal(r.expiring), nearestExpiry: dayOf(r.nearest), batches: Number(r.batches) });
  }
  return map;
}
