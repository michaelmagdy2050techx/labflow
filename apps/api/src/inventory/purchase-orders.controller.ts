import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Amount, money } from '../common/money.js';
import { PageQuery } from '../common/pagination.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { RequireFeature } from '../entitlements/entitlements.service.js';
import { labClock, nextNumber } from '../finance/numbering.js';
import { Prisma } from '../generated/prisma/client.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { MANAGE } from './inventory.controller.js';
import { asDate, batchFor, day, dayOf, labToday, put, qty, Qty, record, storeOf } from './stock.js';

const PURCHASE = 'inventory.purchase';
const APPROVE = 'inventory.purchase.approve';
const BILL = 'finance.expenses.submit';

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);
const Line = z.object({ itemId: z.uuid(), quantity: Qty, unitCost: Amount }).strict();
const Lines = z
  .array(Line)
  .min(1, 'ضيف صنف واحد على الأقل')
  .max(100)
  .refine((ls) => new Set(ls.map((l) => l.itemId)).size === ls.length, 'كل صنف يتكتب مرة واحدة في الأمر');
const OrderBody = z.object({ branchId: z.uuid(), supplierId: z.uuid(), expectedAt: day.nullable().optional().default(null), notes: optText(500), lines: Lines }).strict();
const EditBody = OrderBody.omit({ branchId: true });
const ListQuery = PageQuery.extend({
  status: z.enum(['DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED']).optional(),
  branchId: z.uuid().optional(),
  supplierId: z.uuid().optional(),
});
const ReasonBody = z.object({ reason: z.string().trim().min(3, 'اكتب السبب').max(300) }).strict();
const ReceiveBody = z
  .object({
    lines: z
      .array(z.object({ lineId: z.uuid(), quantity: Qty, batchNo: optText(60), expiresAt: day.nullable().optional().default(null) }).strict())
      .min(1, 'اختار صنف واحد على الأقل'),
  })
  .strict();
const BillBody = z.object({ categoryId: z.uuid() }).strict();

const person = { select: { id: true, fullNameAr: true } } as const;
const poSelect = {
  id: true, poNo: true, status: true, currency: true, total: true, expectedAt: true, notes: true, createdAt: true, submittedAt: true,
  approvedAt: true, cancelledAt: true, cancelReason: true, receivedAt: true,
  supplier: { select: { id: true, name: true, phone: true } },
  warehouse: { select: { id: true, branchId: true, branch: { select: { id: true, nameAr: true } } } },
  createdBy: person,
  approvedBy: person,
  cancelledBy: person,
  expense: { select: { id: true, expenseNo: true, status: true } },
  purchaseOrderLines: {
    orderBy: { id: 'asc' },
    select: { id: true, quantityOrdered: true, quantityReceived: true, unitCost: true, item: { select: { id: true, sku: true, nameAr: true, unit: true, trackBatches: true } } },
  },
} satisfies Prisma.PurchaseOrderSelect;
type PoRow = Prisma.PurchaseOrderGetPayload<{ select: typeof poSelect }>;

const out = ({ purchaseOrderLines, warehouse, total, expectedAt, ...po }: PoRow) => {
  const lines = purchaseOrderLines.map((l) => ({
    id: l.id,
    item: l.item,
    quantityOrdered: qty(l.quantityOrdered),
    quantityReceived: qty(l.quantityReceived),
    remaining: new Decimal(l.quantityOrdered.toString()).minus(l.quantityReceived.toString()).toString(),
    unitCost: money(l.unitCost.toString()),
    lineTotal: money(new Decimal(l.quantityOrdered.toString()).times(l.unitCost.toString())),
    receivedValue: money(new Decimal(l.quantityReceived.toString()).times(l.unitCost.toString())),
  }));
  return {
    ...po,
    branch: warehouse.branch,
    branchId: warehouse.branchId,
    expectedAt: dayOf(expectedAt),
    total: money(total.toString()),
    receivedValue: money(lines.reduce((s, l) => s.plus(l.receivedValue), new Decimal(0))),
    lines,
  };
};

const sees = (a: Access, branchId: string) => can(a, PURCHASE, branchId) || can(a, APPROVE, branchId) || can(a, MANAGE, branchId);

/**
 * Purchase orders to suppliers with a two-person rule: one person drafts and submits, a different person with
 * `inventory.purchase.approve` approves. Approved orders are received (possibly in parts) into the branch's
 * store as batches with lot numbers and expiry dates. A fully received order is billed once, as an expense
 * against the supplier, which then goes through the expense approval and payment.
 */
@ApiTags('inventory')
@TenantRoute()
@RequireFeature('module.inventory')
@Controller('v1/purchase-orders')
export class PurchaseOrdersController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission(PURCHASE, APPROVE, MANAGE)
  async list(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>) {
    if (q.branchId && !sees(a, q.branchId)) throw outOfScope();
    const scopes = [branchesWith(a, PURCHASE), branchesWith(a, APPROVE), branchesWith(a, MANAGE)];
    const scope = scopes.includes('all') ? 'all' : [...new Set(scopes.flat() as string[])];
    return this.db.read(p.tenantId, async (db) => {
      const base: Prisma.PurchaseOrderWhereInput = {
        ...(q.branchId ? { warehouse: { branchId: q.branchId } } : scope === 'all' ? {} : { warehouse: { branchId: { in: scope } } }),
        ...(q.supplierId ? { supplierId: q.supplierId } : {}),
      };
      const where = { ...base, ...(q.status ? { status: q.status } : {}) };
      const [rows, total, byStatus] = await Promise.all([
        db.purchaseOrder.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: poSelect }),
        db.purchaseOrder.count({ where }),
        db.purchaseOrder.groupBy({ by: ['status'], where: base, _count: true }),
      ]);
      return { items: rows.map(out), page: q.page, pageSize: q.pageSize, total, counts: Object.fromEntries(byStatus.map((s) => [s.status, s._count])) };
    });
  }

  @Get(':id')
  @RequirePermission(PURCHASE, APPROVE, MANAGE)
  async detail(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => out(await visible(db, a, id)));
  }

  @Post()
  @RequirePermission(PURCHASE)
  async create(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(OrderBody)) b: z.output<typeof OrderBody>, @Meta() meta: RequestMeta) {
    if (!can(a, PURCHASE, b.branchId)) throw outOfScope();
    return this.db.tx(p.tenantId, async (db) => {
      const { timeZone, currency } = await labClock(db);
      await checkOrder(db, b);
      const warehouseId = await storeOf(db, p.tenantId, b.branchId);
      const poNo = await nextNumber(db, p.tenantId, 'PO', timeZone);
      const created = await db.purchaseOrder.create({
        data: {
          tenantId: p.tenantId, poNo, supplierId: b.supplierId, warehouseId, currency, total: totalOf(b.lines), expectedAt: b.expectedAt ? asDate(b.expectedAt) : null,
          notes: b.notes, createdById: p.userId,
        },
        select: { id: true },
      });
      await addLines(db, p.tenantId, created.id, b.lines);
      const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: created.id }, select: poSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'purchase_order.create', entityType: 'PurchaseOrder', entityId: po.id, metadata: { poNo, total: money(po.total.toString()) }, meta }, db);
      return out(po);
    });
  }

  /** Replaces supplier, date, notes and lines of a draft. */
  @Put(':id')
  @RequirePermission(PURCHASE)
  async edit(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(EditBody)) b: z.output<typeof EditBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const po = await locked(db, a, id, PURCHASE);
      if (po.status !== 'DRAFT') throw AppError.conflict('PO_NOT_DRAFT', 'الأمر ده اتبعت للاعتماد. مينفعش يتعدّل.');
      await checkOrder(db, b);
      await db.purchaseOrderLine.deleteMany({ where: { purchaseOrderId: id } });
      await db.purchaseOrder.update({
        where: { id },
        data: { supplierId: b.supplierId, expectedAt: b.expectedAt ? asDate(b.expectedAt) : null, notes: b.notes, total: totalOf(b.lines) },
      });
      await addLines(db, p.tenantId, id, b.lines);
      const done = await db.purchaseOrder.findUniqueOrThrow({ where: { id }, select: poSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'purchase_order.edit', entityType: 'PurchaseOrder', entityId: id, metadata: { total: money(done.total.toString()) }, meta }, db);
      return out(done);
    });
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(PURCHASE)
  async submit(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const po = await locked(db, a, id, PURCHASE);
      if (po.status !== 'DRAFT') throw AppError.conflict('PO_NOT_DRAFT', 'الأمر ده اتبعت قبل كده.');
      const done = await db.purchaseOrder.update({ where: { id }, data: { status: 'SUBMITTED', submittedAt: new Date() }, select: poSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'purchase_order.submit', entityType: 'PurchaseOrder', entityId: id, metadata: {}, meta }, db);
      return out(done);
    });
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  async approve(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const po = await locked(db, a, id, APPROVE);
      if (po.status !== 'SUBMITTED') throw AppError.conflict('PO_NOT_SUBMITTED', po.status === 'DRAFT' ? 'الأمر لسه مسودة، لازم يتبعت للاعتماد الأول.' : 'الأمر ده اتعامل معاه قبل كده.');
      if (po.createdBy.id === p.userId) throw AppError.forbidden('SELF_APPROVAL', 'مينفعش تعتمد أمر شراء انت اللي عملته. لازم حد تاني.');
      const done = await db.purchaseOrder.update({ where: { id }, data: { status: 'APPROVED', approvedById: p.userId, approvedAt: new Date() }, select: poSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'purchase_order.approve', entityType: 'PurchaseOrder', entityId: id, metadata: { total: money(po.total.toString()) }, meta }, db);
      return out(done);
    });
  }

  /** Sends a submitted order back to draft so its maker can fix it. */
  @Post(':id/return')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  async sendBack(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReasonBody)) b: z.output<typeof ReasonBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const po = await locked(db, a, id, APPROVE);
      if (po.status !== 'SUBMITTED') throw AppError.conflict('PO_NOT_SUBMITTED', 'الأمر ده مش مستني اعتماد.');
      const done = await db.purchaseOrder.update({ where: { id }, data: { status: 'DRAFT', submittedAt: null, notes: appendNote(po.notes, `رجع للتعديل: ${b.reason}`) }, select: poSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'purchase_order.return', entityType: 'PurchaseOrder', entityId: id, metadata: { reason: b.reason }, meta }, db);
      return out(done);
    });
  }

  /** Cancels an order nothing was received against. */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(PURCHASE, APPROVE)
  async cancel(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReasonBody)) b: z.output<typeof ReasonBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const po = await locked(db, a, id, null);
      if (!can(a, PURCHASE, po.warehouse.branchId) && !can(a, APPROVE, po.warehouse.branchId)) throw outOfScope();
      if (!['DRAFT', 'SUBMITTED', 'APPROVED'].includes(po.status)) {
        throw AppError.conflict('PO_HAS_RECEIPTS', po.status === 'CANCELLED' ? 'الأمر ده اتلغى قبل كده.' : 'اتستلم بضاعة على الأمر ده. اقفله بدل ما تلغيه.');
      }
      const done = await db.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED', cancelledById: p.userId, cancelledAt: new Date(), cancelReason: b.reason }, select: poSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'purchase_order.cancel', entityType: 'PurchaseOrder', entityId: id, metadata: { reason: b.reason }, meta }, db);
      return out(done);
    });
  }

  /** Closes a partly received order when the rest will not come; it is then complete and can be billed. */
  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission(PURCHASE)
  async close(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReasonBody)) b: z.output<typeof ReasonBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const po = await locked(db, a, id, PURCHASE);
      if (po.status !== 'PARTIALLY_RECEIVED') throw AppError.conflict('PO_NOT_PARTIAL', 'الإقفال بيكون للأمر اللي اتستلم جزء منه بس.');
      const done = await db.purchaseOrder.update({ where: { id }, data: { status: 'RECEIVED', receivedAt: new Date(), notes: appendNote(po.notes, `اتقفل والباقي مش جاي: ${b.reason}`) }, select: poSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'purchase_order.close', entityType: 'PurchaseOrder', entityId: id, metadata: { reason: b.reason }, meta }, db);
      return out(done);
    });
  }

  /** Receives goods of an approved order into the branch store, never more than was ordered. */
  @Post(':id/receive')
  @HttpCode(200)
  @RequirePermission(PURCHASE, MANAGE)
  async receive(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReceiveBody)) b: z.output<typeof ReceiveBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const po = await locked(db, a, id, null);
      const branchId = po.warehouse.branchId;
      if (!can(a, PURCHASE, branchId) && !can(a, MANAGE, branchId)) throw outOfScope();
      if (po.status !== 'APPROVED' && po.status !== 'PARTIALLY_RECEIVED') {
        throw AppError.conflict('PO_NOT_RECEIVABLE', po.status === 'RECEIVED' ? 'الأمر ده اتستلم بالكامل.' : 'الأمر لازم يتعتمد الأول قبل الاستلام.');
      }
      if (new Set(b.lines.map((l) => l.lineId)).size !== b.lines.length) throw AppError.badRequest('VALIDATION_FAILED', 'كل سطر يتكتب مرة واحدة.');
      const today = await labToday(db);
      for (const r of b.lines) {
        const line = po.purchaseOrderLines.find((l) => l.id === r.lineId);
        if (!line) throw AppError.badRequest('LINE_INVALID', 'السطر ده مش في الأمر.');
        const remaining = new Decimal(line.quantityOrdered.toString()).minus(line.quantityReceived.toString());
        if (remaining.lt(r.quantity)) {
          throw AppError.conflict('OVER_RECEIPT', `المتبقي من ${line.item.nameAr} ${remaining.toString()} ${line.item.unit} بس.`, { lineId: line.id, remaining: remaining.toString() });
        }
        const expiresAt = line.item.trackBatches ? r.expiresAt : null;
        const batchNo = batchFor(line.item, r.batchNo, expiresAt, today);
        const unitCost = money(line.unitCost.toString());
        const batchId = await put(db, { tenantId: p.tenantId, itemId: line.item.id, warehouseId: po.warehouse.id, batchNo, expiresAt, quantity: r.quantity, unitCost, supplierId: po.supplier.id });
        await record(db, { tenantId: p.tenantId, itemId: line.item.id, batchId, warehouseId: po.warehouse.id, type: 'RECEIPT', quantity: r.quantity, unitCost, refType: 'PURCHASE_ORDER', refId: po.id, actorId: p.userId });
        await db.purchaseOrderLine.update({ where: { id: line.id }, data: { quantityReceived: { increment: r.quantity } } });
      }
      const lines = await db.purchaseOrderLine.findMany({ where: { purchaseOrderId: id }, select: { quantityOrdered: true, quantityReceived: true } });
      const complete = lines.every((l) => new Decimal(l.quantityReceived.toString()).gte(l.quantityOrdered.toString()));
      const done = await db.purchaseOrder.update({
        where: { id },
        data: complete ? { status: 'RECEIVED', receivedAt: new Date() } : { status: 'PARTIALLY_RECEIVED' },
        select: poSelect,
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'purchase_order.receive', entityType: 'PurchaseOrder', entityId: id, metadata: { lines: b.lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity })), complete }, meta }, db);
      return out(done);
    });
  }

  /**
   * Bills a received order once: an expense for the value actually received, against the supplier, waiting
   * for approval like any expense. Paying it is done from the expenses screen.
   */
  @Post(':id/bill')
  @RequirePermission(BILL)
  async bill(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(BillBody)) b: z.output<typeof BillBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const po = await locked(db, a, id, null);
      const branchId = po.warehouse.branchId;
      if (!can(a, BILL, branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تسجل مصروفات في الفرع ده.');
      if (po.status !== 'RECEIVED') throw AppError.conflict('PO_NOT_RECEIVED', 'الفاتورة بتتسجل بعد ما الأمر يتستلم بالكامل أو يتقفل.');
      if (po.expense) throw AppError.conflict('PO_ALREADY_BILLED', `الأمر ده اتسجل كمصروف ${po.expense.expenseNo} قبل كده.`);
      const value = out(po).receivedValue;
      if (!new Decimal(value).gt(0)) throw AppError.conflict('PO_NOTHING_TO_BILL', 'قيمة اللي اتستلم صفر، مفيش حاجة تتسجل.');
      const category = await db.expenseCategory.findUnique({ where: { id: b.categoryId }, select: { isActive: true } });
      if (!category?.isActive) throw AppError.badRequest('CATEGORY_INVALID', 'اختار بند مصروف موجود.');
      const { timeZone, currency } = await labClock(db);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
      const expenseNo = await nextNumber(db, p.tenantId, 'EXP', timeZone);
      const e = await db.expense.create({
        data: {
          tenantId: p.tenantId, expenseNo, branchId, categoryId: b.categoryId, supplierId: po.supplier.id, description: `أمر شراء ${po.poNo} من ${po.supplier.name}`,
          amount: value, currency, status: 'SUBMITTED', incurredOn: asDate(today), createdById: p.userId, purchaseOrderId: po.id,
        },
        select: { id: true, expenseNo: true, amount: true, status: true },
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'purchase_order.bill', entityType: 'PurchaseOrder', entityId: id, metadata: { expenseId: e.id, expenseNo, amount: value }, meta }, db);
      return { id: e.id, expenseNo: e.expenseNo, amount: money(e.amount.toString()), status: e.status };
    });
  }
}

const outOfScope = () => AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشتغل على مشتريات الفرع ده.');
const totalOf = (lines: { quantity: string; unitCost: string }[]) => money(lines.reduce((s, l) => s.plus(new Decimal(l.quantity).times(l.unitCost)), new Decimal(0)));
const appendNote = (notes: string | null, add: string) => (notes ? `${notes}\n${add}` : add).slice(0, 2000);

async function addLines(db: TenantClient, tenantId: string, purchaseOrderId: string, lines: { itemId: string; quantity: string; unitCost: string }[]) {
  await db.purchaseOrderLine.createMany({ data: lines.map((l) => ({ tenantId, purchaseOrderId, itemId: l.itemId, quantityOrdered: l.quantity, unitCost: l.unitCost })) });
}

async function checkOrder(db: TenantClient, b: { supplierId: string; lines: { itemId: string }[]; expectedAt: string | null }) {
  if (!(await db.supplier.count({ where: { id: b.supplierId, isActive: true } }))) throw AppError.badRequest('SUPPLIER_INVALID', 'المورد مش موجود أو موقوف.');
  const ok = await db.inventoryItem.count({ where: { id: { in: b.lines.map((l) => l.itemId) }, isActive: true } });
  if (ok !== b.lines.length) throw AppError.badRequest('ITEM_INVALID', 'فيه صنف مش موجود أو موقوف.');
}

async function visible(db: TenantClient, a: Access, id: string): Promise<PoRow> {
  const po = await db.purchaseOrder.findUnique({ where: { id }, select: poSelect });
  if (!po || !sees(a, po.warehouse.branchId)) throw AppError.notFound();
  return po;
}

/** Locks the order row; checks `perm` in its branch when given. */
async function locked(db: TenantClient, a: Access, id: string, perm: string | null): Promise<PoRow> {
  await db.$executeRaw`SELECT 1 FROM "PurchaseOrder" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const po = await visible(db, a, id);
  if (perm && !can(a, perm, po.warehouse.branchId)) throw outOfScope();
  return po;
}
