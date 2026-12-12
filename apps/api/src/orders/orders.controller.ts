import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { IdempotencyService } from '../common/idempotency.service.js';
import { Amount, money } from '../common/money.js';
import type { Page } from '../common/pagination.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { EntitlementService } from '../entitlements/entitlements.service.js';
import { discountLimit } from '../finance/billing-settings.js';
import { labClock, nextNumber, periodOf } from '../finance/numbering.js';
import { lockLimit } from '../lab/scope.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { type AppliedRule, applyRule } from '../discounts/rules.js';
import { applyDiscount, type ItemRef, priceItems } from './pricing.js';

const Item = z.union([z.object({ testId: z.uuid() }).strict(), z.object({ packageId: z.uuid() }).strict()]);
const CreateBody = z
  .object({
    patientId: z.uuid(),
    branchId: z.uuid(),
    items: z.array(Item).min(1, 'اختار تحليل واحد على الأقل').max(100),
    priority: z.enum(['ROUTINE', 'URGENT', 'STAT']).default('ROUTINE'),
    source: z.enum(['WALK_IN', 'PHONE']).default('WALK_IN'),
    clinicalNotes: z
      .string()
      .trim()
      .max(1000)
      .nullable()
      .optional()
      .transform((v) => v || null),
    /** a manual discount, within the giver's limit */
    discount: z
      .object({
        type: z.enum(['PERCENT', 'FIXED']),
        value: Amount.refine((v) => new Decimal(v).gt(0), 'قيمة الخصم لازم تكون أكبر من صفر'),
        reason: z.string().trim().min(3, 'اكتب سبب الخصم').max(200),
      })
      .strict()
      .optional(),
    /** a ready-made discount picked from the list (one without a code) */
    discountId: z.uuid().optional(),
    /** a ready-made discount's code, as the patient gave it */
    discountCode: z.string().trim().min(1, 'اكتب كود الخصم').max(40).optional(),
    /** what the screen showed; if prices changed meanwhile the order is refused instead of charging a different amount */
    expectedTotal: Amount.optional(),
    /** the booking this order closes: a checked-in branch visit or a collected home visit (whose travel fee is added) */
    appointmentId: z.uuid().optional(),
    /** the doctor who sent the patient, from the lab's directory; used for referral counts only */
    referringDoctorId: z.uuid().nullable().optional().transform((v) => v ?? null),
  })
  .strict()
  .refine((b) => [b.discount, b.discountId, b.discountCode].filter((x) => x !== undefined).length <= 1, { message: 'خصم واحد بس على الطلب: يدوي أو جاهز أو بكود', path: ['discount'] });
const DoctorBody = z.object({ doctorId: z.uuid().nullable() }).strict();
const ListQuery = z.object({
  q: z.string().trim().max(100).default(''),
  branchId: z.uuid().optional(),
  patientId: z.uuid().optional(),
  status: z.enum(['REGISTERED', 'AWAITING_COLLECTION', 'COLLECTED', 'IN_PROGRESS', 'PARTIALLY_RELEASED', 'RELEASED', 'CANCELLED']).optional(),
  unpaid: z.enum(['1', 'true']).optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const CancelBody = z.object({ reason: z.string().trim().min(3, 'اكتب سبب الإلغاء').max(300) }).strict();

/** Orders over the plan's monthly limit are still accepted up to this share, so a lab is never stuck mid-day (docs/10 §4). */
const SOFT_BUFFER = new Decimal('0.05');

const listSelect = {
  id: true, orderNo: true, status: true, priority: true, createdAt: true, total: true,
  branch: { select: { id: true, code: true, nameAr: true } },
  patient: { select: { id: true, patientNo: true, fullNameAr: true, phone: true } },
  invoices: { where: { voidedAt: null }, take: 1, select: { id: true, status: true, balanceDue: true } },
  _count: { select: { orderItems: { where: { parentItemId: null } } } },
} as const;

/**
 * Patient orders at reception. Prices come from the catalog at the moment of ordering and are copied onto
 * the order, so later price changes never alter an order. Each order gets its invoice at once.
 */
@ApiTags('orders')
@TenantRoute()
@Controller('v1/orders')
export class OrdersController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly idem: IdempotencyService,
  ) {}

  @Get()
  @RequirePermission('orders.read')
  async list(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>): Promise<Page<unknown>> {
    const scope = branchesWith(a, 'orders.read');
    if (q.branchId && scope !== 'all' && !scope.includes(q.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشوف طلبات الفرع ده.');
    return this.db.read(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const where = {
        ...(q.branchId ? { branchId: q.branchId } : scope === 'all' ? {} : { branchId: { in: scope } }),
        ...(q.patientId ? { patientId: q.patientId } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.unpaid ? { invoices: { some: { voidedAt: null, balanceDue: { gt: 0 } } } } : {}),
        ...(q.date ? { createdAt: dayRange(q.date, timeZone) } : {}),
        ...(q.q
          ? {
              OR: [
                { orderNo: { contains: q.q, mode: 'insensitive' as const } },
                { patient: { fullNameAr: { contains: q.q } } },
                { patient: { patientNo: { contains: q.q, mode: 'insensitive' as const } } },
                ...(q.q.replace(/\D/g, '').length >= 4 ? [{ patient: { phone: { contains: q.q.replace(/\D/g, '').replace(/^0/, '') } } }] : []),
              ],
            }
          : {}),
      };
      const [rows, total] = await Promise.all([
        db.order.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: listSelect }),
        db.order.count({ where }),
      ]);
      return {
        items: rows.map(({ invoices: [inv], _count, total: t, ...o }) => ({
          ...o,
          total: money(t.toString()),
          items: _count.orderItems,
          invoice: inv ? { id: inv.id, status: inv.status, balanceDue: money(inv.balanceDue.toString()) } : null,
        })),
        page: q.page,
        pageSize: q.pageSize,
        total,
      };
    });
  }

  @Get(':id')
  @RequirePermission('orders.read')
  async get(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, (db) => orderDetail(db, id, a));
  }

  /** Price check before saving: same rules and numbers as creating the order. */
  @Post('quote')
  @HttpCode(200)
  @RequirePermission('orders.create')
  async quote(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(CreateBody)) b: z.output<typeof CreateBody>) {
    if (!can(a, 'orders.create', b.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تسجل طلبات في الفرع ده.');
    return this.db.read(p.tenantId, async (db) => {
      const priced = await this.price(db, a, b);
      return {
        lines: priced.lines.map(({ children, ...l }, i) => ({ ...l, tests: children.length, discount: priced.discount.perLine[i]! })), subtotal: priced.subtotal,
        discountTotal: priced.discount.total, discount: discountOf(priced.rule, b.discount?.reason ?? null, priced.discount.total), travelFee: priced.travelFee, total: priced.total,
      };
    });
  }

  @Post()
  @RequirePermission('orders.create')
  async create(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Body(new ZodPipe(CreateBody)) b: z.output<typeof CreateBody>,
    @Headers('idempotency-key') key: string | undefined,
    @Meta() meta: RequestMeta,
  ) {
    if (!can(a, 'orders.create', b.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تسجل طلبات في الفرع ده.');
    return this.idem.run(`${p.tenantId}:${p.userId}:order`, key, b, () =>
      this.db.tx(p.tenantId, async (db) => {
        const patient = await db.patient.findFirst({ where: { id: b.patientId, anonymizedAt: null }, select: { id: true, isActive: true } });
        if (!patient) throw AppError.badRequest('PATIENT_INVALID', 'المريض مش موجود.');
        const branch = await db.branch.findUnique({ where: { id: b.branchId }, select: { isActive: true } });
        if (!branch) throw AppError.badRequest('BRANCH_INVALID', 'الفرع مش موجود.');
        if (!branch.isActive) throw AppError.badRequest('BRANCH_INACTIVE', 'الفرع ده موقوف ومينفعش يتسجل عليه طلبات.');
        if (b.referringDoctorId) await assertDoctor(db, b.referringDoctorId);

        if (b.appointmentId) await db.$executeRaw`SELECT 1 FROM "Appointment" WHERE "id" = ${b.appointmentId}::uuid FOR UPDATE`;
        const priced = await this.price(db, a, b, true);
        if (b.expectedTotal !== undefined && b.expectedTotal !== priced.total) {
          throw AppError.conflict('PRICE_CHANGED', 'الأسعار اتغيرت من ساعة ما فتحت الطلب. راجع الإجمالي الجديد.', { total: priced.total });
        }
        const overLimit = await this.countOrder(db, p.tenantId);
        const { timeZone, currency } = await labClock(db);

        const orderNo = await nextNumber(db, p.tenantId, 'ORD', timeZone);
        const order = await db.order.create({
          data: {
            tenantId: p.tenantId, orderNo, patientId: b.patientId, branchId: b.branchId, status: 'REGISTERED', priority: b.priority, source: priced.appointment?.source ?? b.source,
            appointmentId: priced.appointment?.id ?? null, referringDoctorId: b.referringDoctorId,
            clinicalNotes: b.clinicalNotes, currency, subtotal: priced.subtotal, discountTotal: priced.discount.total, total: priced.total, createdById: p.userId,
            discountId: priced.rule?.id ?? null, discountName: priced.rule?.name ?? null, discountCode: priced.rule?.code ?? null,
            discountReason: priced.rule ? null : (b.discount?.reason ?? null),
          },
          select: { id: true },
        });
        const itemIds: string[] = [];
        for (const [i, l] of priced.lines.entries()) {
          const item = await db.orderItem.create({
            data: { tenantId: p.tenantId, orderId: order.id, testId: l.testId, packageId: l.packageId, nameArSnapshot: l.nameAr, nameEnSnapshot: l.nameEn, unitPrice: l.unitPrice, discountAmount: priced.discount.perLine[i]! },
            select: { id: true },
          });
          itemIds.push(item.id);
          if (l.children.length) {
            await db.orderItem.createMany({
              data: l.children.map((c) => ({ tenantId: p.tenantId, orderId: order.id, parentItemId: item.id, testId: c.testId, nameArSnapshot: c.nameAr, nameEnSnapshot: c.nameEn, unitPrice: '0' })),
            });
          }
        }
        if (priced.appointment) {
          await db.appointment.update({ where: { id: priced.appointment.id }, data: { status: 'COMPLETED', checkedInAt: priced.appointment.checkedInAt ?? new Date() } });
        }
        const invoiceNo = await nextNumber(db, p.tenantId, 'INV', timeZone);
        const paid = new Decimal(priced.total).isZero();
        await db.invoice.create({
          data: {
            tenantId: p.tenantId, invoiceNo, orderId: order.id, patientId: b.patientId, branchId: b.branchId, status: paid ? 'PAID' : 'ISSUED', currency,
            subtotal: priced.subtotal, discountTotal: priced.discount.total, total: priced.total, balanceDue: priced.total, issuedAt: new Date(), createdById: p.userId,
            invoiceLines: {
              create: priced.lines.map((l, i) => ({
                orderItemId: itemIds[i], description: l.nameAr, unitPrice: l.unitPrice, discount: priced.discount.perLine[i]!,
                lineTotal: money(new Decimal(l.unitPrice).minus(priced.discount.perLine[i]!)),
              })).concat(
                new Decimal(priced.travelFee).isZero() ? [] : [{ orderItemId: undefined, description: 'رسوم الزيارة المنزلية', unitPrice: priced.travelFee, discount: '0', lineTotal: priced.travelFee }],
              ),
            },
          },
        });
        await this.audit.record(
          p.tenantId,
          {
            actorType: 'STAFF', actorId: p.userId, action: 'order.create', entityType: 'Order', entityId: order.id,
            metadata: {
              orderNo, total: priced.total, appointmentId: priced.appointment?.id ?? null, items: priced.lines.length,
              discount: priced.rule
                ? { discountId: priced.rule.id, name: priced.rule.name, code: priced.rule.code, amount: priced.discount.total }
                : b.discount
                  ? { ...b.discount, amount: priced.discount.total }
                  : null,
            },
            meta,
          },
          db,
        );
        return { ...(await orderDetail(db, order.id, a)), overPlanLimit: overLimit };
      }),
    );
  }

  /** Sets or clears the referring doctor after registration (e.g. the patient remembered later). Counts only. */
  @Put(':id/referring-doctor')
  @HttpCode(200)
  @RequirePermission('orders.create')
  async setDoctor(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DoctorBody)) b: z.output<typeof DoctorBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      await db.$executeRaw`SELECT 1 FROM "Order" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const o = await db.order.findUnique({ where: { id }, select: { branchId: true, status: true, referringDoctorId: true } });
      if (!o || !can(a, 'orders.read', o.branchId)) throw AppError.notFound();
      if (!can(a, 'orders.create', o.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تعدّل طلبات الفرع ده.');
      if (o.status === 'CANCELLED') throw AppError.conflict('ORDER_CANCELLED', 'الطلب ده ملغي.');
      if (b.doctorId) await assertDoctor(db, b.doctorId);
      if (o.referringDoctorId !== b.doctorId) {
        await db.order.update({ where: { id }, data: { referringDoctorId: b.doctorId } });
        await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'order.referring_doctor', entityType: 'Order', entityId: id, metadata: { from: o.referringDoctorId, to: b.doctorId }, meta }, db);
      }
      return orderDetail(db, id, a);
    });
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('orders.cancel')
  async cancel(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CancelBody)) b: z.output<typeof CancelBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      await db.$executeRaw`SELECT 1 FROM "Order" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const o = await db.order.findUnique({ where: { id }, select: { branchId: true, status: true, orderItems: { select: { status: true, specimenId: true } } } });
      if (!o || !can(a, 'orders.read', o.branchId)) throw AppError.notFound();
      if (!can(a, 'orders.cancel', o.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تلغي طلبات الفرع ده.');
      if (o.status === 'CANCELLED') throw AppError.conflict('ORDER_CANCELLED', 'الطلب ده ملغي بالفعل.');
      if (o.status !== 'REGISTERED' || o.orderItems.some((i) => i.status !== 'PENDING' || i.specimenId)) {
        throw AppError.conflict('ORDER_IN_PROGRESS', 'الطلب بدأ شغل عليه (عينات اتسحبت أو نتايج). مينفعش يتلغي كله.');
      }
      await db.order.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: b.reason } });
      await db.orderItem.updateMany({ where: { orderId: id }, data: { status: 'CANCELLED' } });
      // The invoice is voided; money already paid stays recorded until it is refunded.
      await db.invoice.updateMany({ where: { orderId: id, voidedAt: null }, data: { status: 'VOID', voidedAt: new Date(), voidReason: b.reason, balanceDue: 0 } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'order.cancel', entityType: 'Order', entityId: id, metadata: { reason: b.reason }, meta }, db);
      return orderDetail(db, id, a);
    });
  }

  /**
   * Prices the order exactly as it will be saved. A ready-made discount was set by someone allowed to, so it is not held
   * to the giver's manual limit; a manual one is. `lock` (when saving) locks the ready-made discount's row.
   */
  private async price(db: TenantClient, a: Access, b: z.output<typeof CreateBody>, lock = false) {
    const { lines, subtotal } = await priceItems(db, b.branchId, b.items as ItemRef[]);
    let discount: { total: string; perLine: string[] };
    let rule: AppliedRule | null = null;
    if (b.discountId !== undefined || b.discountCode !== undefined) {
      const r = await applyRule(db, a, b.discountCode !== undefined ? { code: b.discountCode } : { id: b.discountId! }, { branchId: b.branchId, patientId: b.patientId, lines, subtotal, lock });
      discount = r;
      rule = r.rule;
    } else {
      const manual = applyDiscount(lines, subtotal, b.discount);
      if (!manual.percent.isZero() && !can(a, 'catalog.discounts', b.branchId)) {
        const limit = await discountLimit(db);
        if (manual.percent.gt(limit)) {
          throw new AppError(403, 'DISCOUNT_LIMIT', limit.isZero() ? 'الخصم محتاج صلاحية الخصومات.' : `أقصى خصم مسموحلك ${limit.toString()}% من قيمة الطلب.`, { limitPercent: limit.toString() });
        }
      }
      discount = manual;
    }
    const apt = b.appointmentId ? await bookingFor(db, b) : null;
    const travelFee = money(apt?.homeVisit?.travelFee.toString() ?? '0');
    return {
      lines, subtotal: money(new Decimal(subtotal).plus(travelFee)), discount, rule, travelFee, appointment: apt,
      total: money(new Decimal(subtotal).minus(discount.total).plus(travelFee)),
    };
  }

  /** Counts the order against the monthly plan limit (with a small buffer). Returns true when over the limit. */
  private async countOrder(db: TenantClient, tenantId: string): Promise<boolean> {
    await lockLimit(db, tenantId, 'limit.orders_monthly');
    const { month } = periodOf(new Date(), 'UTC');
    const row = await db.usageCounter.findUnique({ where: { tenantId_metric_period: { tenantId, metric: 'ORDERS', period: month } }, select: { value: true } });
    const used = row?.value ?? 0n;
    const limit = await this.entitlements.limitOf(tenantId, 'limit.orders_monthly');
    if (limit !== null) {
      const buffer = BigInt(new Decimal(limit.toString()).mul(SOFT_BUFFER).ceil().toString());
      if (used + 1n > limit + (buffer > 0n ? buffer : 1n) || limit === 0n) {
        throw new AppError(402, 'PLAN_LIMIT_REACHED', 'المعمل وصل لأقصى عدد طلبات في الشهر في الباقة الحالية. كلّم صاحب المعمل يرقّي الباقة.', {
          feature: 'limit.orders_monthly', limit: limit.toString(), usage: used.toString(),
        });
      }
    }
    await db.usageCounter.upsert({
      where: { tenantId_metric_period: { tenantId, metric: 'ORDERS', period: month } },
      create: { tenantId, metric: 'ORDERS', period: month, value: 1n },
      update: { value: { increment: 1n } },
    });
    return limit !== null && used + 1n > limit;
  }
}

/** Start and end of a calendar day in the lab's time zone. */
function dayRange(date: string, timeZone: string): { gte: Date; lt: Date } {
  const probe = new Date(`${date}T12:00:00Z`);
  const local = new Date(probe.toLocaleString('en-US', { timeZone }));
  const offsetMs = local.getTime() - probe.getTime();
  const start = new Date(new Date(`${date}T00:00:00Z`).getTime() - offsetMs);
  return { gte: start, lt: new Date(start.getTime() + 86_400_000) };
}

/** Everything the order screen and the receipt need. 404 outside the reader's branches. */
export async function orderDetail(db: TenantClient, id: string, a: Access) {
  const o = await db.order.findUnique({
    where: { id },
    select: {
      id: true, orderNo: true, status: true, priority: true, source: true, clinicalNotes: true, currency: true, subtotal: true, discountTotal: true, total: true,
      discountId: true, discountName: true, discountCode: true, discountReason: true, createdAt: true, cancelledAt: true, cancelReason: true, branchId: true, createdById: true,
      appointment: { select: { id: true, appointmentNo: true, type: true } },
      referringDoctor: { select: { id: true, doctorNo: true, fullNameAr: true, specialty: true } },
      branch: { select: { id: true, code: true, nameAr: true, nameEn: true, addressAr: true, phone: true } },
      patient: { select: { id: true, patientNo: true, fullNameAr: true, fullNameEn: true, sex: true, birthDate: true, phone: true } },
      orderItems: {
        orderBy: { createdAt: 'asc' },
        select: { id: true, parentItemId: true, testId: true, packageId: true, nameArSnapshot: true, nameEnSnapshot: true, unitPrice: true, discountAmount: true, status: true },
      },
      invoices: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: {
          id: true, invoiceNo: true, status: true, subtotal: true, discountTotal: true, total: true, amountPaid: true, balanceDue: true, issuedAt: true, voidedAt: true,
          payments: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true, paymentNo: true, method: true, amount: true, status: true, paidAt: true, providerRef: true,
              receivedBy: { select: { id: true, fullNameAr: true } },
              refunds: { orderBy: { createdAt: 'asc' }, select: { id: true, amount: true, reason: true, status: true, createdAt: true, processedAt: true, requestedById: true } },
            },
          },
        },
      },
    },
  });
  if (!o || !can(a, 'orders.read', o.branchId)) throw AppError.notFound();
  const createdBy = o.createdById ? await db.user.findUnique({ where: { id: o.createdById }, select: { fullNameAr: true } }) : null;
  const m = (v: { toString(): string }) => money(v.toString());
  const items = o.orderItems.filter((i) => !i.parentItemId);
  const [inv] = o.invoices;
  return {
    id: o.id, orderNo: o.orderNo, status: o.status, priority: o.priority, source: o.source, clinicalNotes: o.clinicalNotes, currency: o.currency,
    createdAt: o.createdAt, cancelledAt: o.cancelledAt, cancelReason: o.cancelReason, createdBy: createdBy?.fullNameAr ?? null,
    branch: o.branch,
    appointment: o.appointment,
    referringDoctor: o.referringDoctor,
    patient: { ...o.patient, birthDate: o.patient.birthDate ? o.patient.birthDate.toISOString().slice(0, 10) : null },
    subtotal: m(o.subtotal), discountTotal: m(o.discountTotal), total: m(o.total),
    discount: discountOf(o.discountId ? { id: o.discountId, name: o.discountName ?? '', code: o.discountCode } : null, o.discountReason, m(o.discountTotal)),
    items: items.map((i) => ({
      id: i.id, testId: i.testId, packageId: i.packageId, nameAr: i.nameArSnapshot, nameEn: i.nameEnSnapshot, unitPrice: m(i.unitPrice), discount: m(i.discountAmount), status: i.status,
      tests: o.orderItems.filter((c) => c.parentItemId === i.id).map((c) => ({ id: c.id, testId: c.testId, nameAr: c.nameArSnapshot, nameEn: c.nameEnSnapshot, status: c.status })),
    })),
    invoice: inv
      ? {
          id: inv.id, invoiceNo: inv.invoiceNo, status: inv.status, subtotal: m(inv.subtotal), discountTotal: m(inv.discountTotal), total: m(inv.total),
          amountPaid: m(inv.amountPaid), balanceDue: m(inv.balanceDue), issuedAt: inv.issuedAt, voidedAt: inv.voidedAt,
          payments: inv.payments.map((pm) => ({
            ...pm, amount: m(pm.amount),
            refunds: pm.refunds.map((r) => ({ ...r, amount: m(r.amount) })),
            refundable: m(pm.refunds.filter((r) => r.status !== 'REJECTED').reduce((s, r) => s.minus(r.amount.toString()), new Decimal(pm.amount.toString()))),
          })),
        }
      : null,
  };
}

/**
 * What the discount on an order was: a ready-made one (its name and code as they were then) or a manual one (with the
 * reason staff gave; orders from before reasons were kept have none). Null when nothing was taken off.
 */
function discountOf(rule: AppliedRule | null, reason: string | null, total: string) {
  if (rule) return { kind: 'RULE' as const, discountId: rule.id, name: rule.name, code: rule.code, reason: null };
  if (reason !== null || total !== '0.00') return { kind: 'MANUAL' as const, discountId: null, name: null, code: null, reason };
  return null;
}

/** A referring doctor must be in this lab's directory and active. */
async function assertDoctor(db: TenantClient, id: string) {
  const d = await db.doctor.findUnique({ where: { id }, select: { isActive: true } });
  if (!d) throw AppError.badRequest('DOCTOR_INVALID', 'الدكتور مش موجود في الدليل.');
  if (!d.isActive) throw AppError.badRequest('DOCTOR_INACTIVE', 'الدكتور ده موقوف في الدليل.');
}

/**
 * The booking an order is registered from. It must be for the same patient and branch, still open (a branch visit
 * booked or checked in, a home visit whose sample was collected), and not already used by another order.
 */
async function bookingFor(db: TenantClient, b: { appointmentId?: string; patientId: string; branchId: string }) {
  const apt = await db.appointment.findUnique({
    where: { id: b.appointmentId! },
    select: { id: true, type: true, status: true, source: true, patientId: true, branchId: true, checkedInAt: true, order: { select: { orderNo: true } }, homeVisit: { select: { status: true, travelFee: true } } },
  });
  if (!apt || apt.patientId !== b.patientId || apt.branchId !== b.branchId) throw AppError.badRequest('APPOINTMENT_INVALID', 'الميعاد ده مش لنفس المريض والفرع.');
  if (apt.order) throw AppError.conflict('APPOINTMENT_HAS_ORDER', `الميعاد ده اتسجل عليه طلب بالفعل (${apt.order.orderNo}).`);
  const open =
    apt.type === 'HOME_COLLECTION'
      ? apt.status === 'CHECKED_IN' && (apt.homeVisit?.status === 'COLLECTED' || apt.homeVisit?.status === 'DELIVERED_TO_LAB')
      : ['REQUESTED', 'CONFIRMED', 'CHECKED_IN'].includes(apt.status);
  if (!open) throw AppError.conflict('APPOINTMENT_NOT_OPEN', apt.type === 'HOME_COLLECTION' ? 'العينة لسه متسحبتش في الزيارة دي.' : 'الميعاد ده مش مفتوح.');
  return apt;
}
