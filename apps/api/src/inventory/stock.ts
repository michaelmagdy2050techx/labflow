import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AppError } from '../common/app-error.js';
import type { TenantClient } from '../database/tenant-db.service.js';
import type { StockMovementType } from '../generated/prisma/client.js';

/** Default store of a branch; created on first use. */
export const DEFAULT_STORE = 'المخزن الرئيسي';
/** Batch number used for items that do not track batches. */
export const GENERAL_BATCH = 'GENERAL';

/** A positive quantity sent as a string, at most three decimals (ml, boxes, pieces). Never floats. */
export const Qty = z
  .string()
  .trim()
  .regex(/^\d{1,11}(\.\d{1,3})?$/, 'الكمية رقم بحد أقصى 3 خانات عشرية')
  .refine((v) => new Decimal(v).gt(0), 'الكمية لازم تكون أكبر من صفر')
  .transform((v) => new Decimal(v).toFixed(3));

/** Decimal column → shortest exact string ("10", "2.5"). */
export const qty = (v: { toString(): string } | null | undefined): string => (v == null ? '0' : new Decimal(v.toString()).toString());

export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'التاريخ بصيغة YYYY-MM-DD').refine((v) => !Number.isNaN(Date.parse(v)), 'تاريخ مش صحيح');
export const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
export const dayOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/** Today as YYYY-MM-DD in the lab's time zone. */
export async function labToday(db: TenantClient): Promise<string> {
  const t = await db.tenant.findFirstOrThrow({ select: { timezone: true } });
  return new Intl.DateTimeFormat('en-CA', { timeZone: t.timezone }).format(new Date());
}

/** The branch's store, created on first use. Throws when the branch is missing or closed. */
export async function storeOf(db: TenantClient, tenantId: string, branchId: string): Promise<string> {
  const b = await db.branch.findUnique({ where: { id: branchId }, select: { isActive: true } });
  if (!b?.isActive) throw AppError.badRequest('BRANCH_INVALID', 'الفرع مش موجود أو مقفول.');
  const w = await db.warehouse.upsert({
    where: { tenantId_branchId_name: { tenantId, branchId, name: DEFAULT_STORE } },
    create: { tenantId, branchId, name: DEFAULT_STORE },
    update: {},
    select: { id: true },
  });
  return w.id;
}

export async function lockBatch(db: TenantClient, id: string) {
  await db.$executeRaw`SELECT 1 FROM "InventoryBatch" WHERE "id" = ${id}::uuid FOR UPDATE`;
}

export interface Movement {
  tenantId: string;
  itemId: string;
  batchId: string;
  warehouseId: string;
  type: StockMovementType;
  quantity: string;
  unitCost?: string | null;
  refType?: 'PURCHASE_ORDER' | 'TRANSFER' | 'MANUAL';
  refId?: string | null;
  reason?: string | null;
  actorId: string;
}

/** Appends to the ledger. The batch quantity is changed by the caller in the same transaction. */
export async function record(db: TenantClient, m: Movement) {
  return db.inventoryMovement.create({
    data: {
      tenantId: m.tenantId, itemId: m.itemId, batchId: m.batchId, warehouseId: m.warehouseId, type: m.type, quantity: m.quantity,
      unitCost: m.unitCost ?? null, refType: m.refType ?? 'MANUAL', refId: m.refId ?? null, reason: m.reason ?? null, actorId: m.actorId,
    },
    select: { id: true },
  });
}

/** Takes stock out of a batch already locked by the caller; never below zero. */
export async function take(db: TenantClient, batch: { id: string; quantityOnHand: { toString(): string } }, quantity: string) {
  if (new Decimal(batch.quantityOnHand.toString()).lt(quantity)) {
    throw AppError.conflict('INSUFFICIENT_STOCK', `الكمية الموجودة في الدفعة دي ${qty(batch.quantityOnHand)} بس.`, { available: qty(batch.quantityOnHand) });
  }
  await db.inventoryBatch.update({ where: { id: batch.id }, data: { quantityOnHand: { decrement: quantity } } });
}

/**
 * Puts stock into the store: into the batch with the same number, or a new one. A batch number that already
 * exists with a different expiry date is refused, so two different lots never merge by mistake.
 */
export async function put(
  db: TenantClient,
  b: { tenantId: string; itemId: string; warehouseId: string; batchNo: string; expiresAt: string | null; quantity: string; unitCost?: string | null; supplierId?: string | null },
): Promise<string> {
  const existing = await db.inventoryBatch.findUnique({
    where: { tenantId_itemId_warehouseId_batchNo: { tenantId: b.tenantId, itemId: b.itemId, warehouseId: b.warehouseId, batchNo: b.batchNo } },
    select: { id: true, expiresAt: true, unitCost: true },
  });
  if (existing) {
    if (dayOf(existing.expiresAt) !== b.expiresAt) {
      throw AppError.conflict('BATCH_EXPIRY_MISMATCH', `رقم الدفعة ${b.batchNo} موجود بتاريخ صلاحية ${dayOf(existing.expiresAt) ?? 'من غير صلاحية'}. اتأكد من الرقم أو التاريخ.`, {
        expiresAt: dayOf(existing.expiresAt),
      });
    }
    await lockBatch(db, existing.id);
    await db.inventoryBatch.update({
      where: { id: existing.id },
      data: { quantityOnHand: { increment: b.quantity }, ...(existing.unitCost == null && b.unitCost != null ? { unitCost: b.unitCost } : {}) },
    });
    return existing.id;
  }
  const c = await db.inventoryBatch.create({
    data: {
      tenantId: b.tenantId, itemId: b.itemId, warehouseId: b.warehouseId, batchNo: b.batchNo, expiresAt: b.expiresAt ? asDate(b.expiresAt) : null,
      quantityOnHand: b.quantity, unitCost: b.unitCost ?? null, supplierId: b.supplierId ?? null,
    },
    select: { id: true },
  });
  return c.id;
}

/** Checks the batch number / expiry an item needs and returns the batch number to use. */
export function batchFor(item: { trackBatches: boolean }, batchNo: string | null | undefined, expiresAt: string | null | undefined, today: string): string {
  if (expiresAt && expiresAt < today) throw AppError.badRequest('ALREADY_EXPIRED', 'تاريخ الصلاحية فات. مينفعش تدخل صنف منتهي للمخزن.');
  if (!item.trackBatches) return GENERAL_BATCH;
  if (!batchNo) throw AppError.badRequest('BATCH_REQUIRED', 'الصنف ده بيتتبع بالدفعات. اكتب رقم الدفعة (Lot).');
  if (batchNo.toUpperCase() === GENERAL_BATCH) throw AppError.badRequest('BATCH_RESERVED', 'رقم الدفعة ده محجوز. اكتب رقم الدفعة اللي على العلبة.');
  return batchNo;
}
