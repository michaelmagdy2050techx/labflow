import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { IdempotencyService } from '../common/idempotency.service.js';
import { Amount, money } from '../common/money.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { orderDetail } from '../orders/orders.controller.js';
import { assertFreshMfa, CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { labClock, nextNumber } from './numbering.js';

/** Recorded by staff at the counter. Online gateway payments arrive only from a configured gateway, never typed in. */
const METHODS = ['CASH', 'CARD', 'MOBILE_WALLET', 'BANK_TRANSFER', 'INSTAPAY'] as const;
const PaymentBody = z
  .object({
    method: z.enum(METHODS),
    amount: Amount.refine((v) => new Decimal(v).gt(0), 'المبلغ لازم يكون أكبر من صفر'),
    reference: z
      .string()
      .trim()
      .max(80)
      .nullable()
      .optional()
      .transform((v) => v || null),
  })
  .strict()
  .refine((b) => b.method === 'CASH' || b.reference, { path: ['reference'], message: 'اكتب رقم العملية من الماكينة أو التحويل' });
const RefundBody = z
  .object({ amount: Amount.refine((v) => new Decimal(v).gt(0), 'المبلغ لازم يكون أكبر من صفر'), reason: z.string().trim().min(3, 'اكتب سبب الاسترداد').max(300) })
  .strict();
const RejectBody = z.object({ reason: z.string().trim().min(3, 'اكتب سبب الرفض').max(300) }).strict();
const RefundsQuery = z.object({ status: z.enum(['REQUESTED', 'PROCESSED', 'REJECTED']).default('REQUESTED') });

/**
 * Money received against an invoice, and refunds. A refund is requested by one person and carried out
 * after a second person approves it. For now refunds apply to cancelled orders: the whole order is voided
 * first, then what was paid is returned.
 */
@ApiTags('finance')
@TenantRoute()
@Controller('v1')
export class PaymentsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly idem: IdempotencyService,
  ) {}

  @Post('invoices/:id/payments')
  @RequirePermission('finance.payments.create')
  async pay(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(PaymentBody)) b: z.output<typeof PaymentBody>,
    @Headers('idempotency-key') key: string | undefined,
    @Meta() meta: RequestMeta,
  ) {
    return this.idem.run(`${p.tenantId}:${p.userId}:pay:${id}`, key, b, () =>
      this.db.tx(p.tenantId, async (db) => {
        const inv = await lockInvoice(db, id);
        if (!can(a, 'finance.payments.create', inv.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تستلم فلوس في الفرع ده.');
        if (inv.status !== 'ISSUED' && inv.status !== 'PARTIALLY_PAID') {
          throw AppError.conflict('INVOICE_NOT_PAYABLE', inv.status === 'PAID' ? 'الفاتورة دي مدفوعة بالكامل.' : 'الفاتورة دي ملغية.');
        }
        const amount = new Decimal(b.amount);
        if (amount.gt(inv.balanceDue.toString())) {
          throw AppError.badRequest('OVERPAYMENT', `المبلغ أكبر من المتبقي (${money(inv.balanceDue.toString())}).`, { balanceDue: money(inv.balanceDue.toString()) });
        }
        let cashSessionId: string | null = null;
        if (b.method === 'CASH') {
          const s = await db.cashSession.findFirst({ where: { branchId: inv.branchId, status: 'OPEN' }, select: { id: true } });
          if (!s) throw AppError.conflict('CASH_DRAWER_CLOSED', 'الخزنة مقفولة في الفرع ده. افتح الخزنة الأول قبل ما تستلم كاش.');
          cashSessionId = s.id;
        }
        const { timeZone, currency } = await labClock(db);
        const paymentNo = await nextNumber(db, p.tenantId, 'RCT', timeZone);
        const payment = await db.payment.create({
          data: {
            tenantId: p.tenantId, paymentNo, invoiceId: id, method: b.method, providerRef: b.reference, amount: money(amount), currency,
            status: 'SUCCEEDED', cashSessionId, receivedById: p.userId, paidAt: new Date(),
          },
          select: { id: true, paymentNo: true },
        });
        const paid = amount.plus(inv.amountPaid.toString());
        const balance = new Decimal(inv.total.toString()).minus(paid);
        await db.invoice.update({ where: { id }, data: { amountPaid: money(paid), balanceDue: money(balance), status: balance.isZero() ? 'PAID' : 'PARTIALLY_PAID' } });
        await this.audit.record(
          p.tenantId,
          { actorType: 'STAFF', actorId: p.userId, action: 'payment.receive', entityType: 'Payment', entityId: payment.id, metadata: { invoiceId: id, method: b.method, amount: money(amount) }, meta },
          db,
        );
        return { payment, order: inv.orderId ? await orderDetail(db, inv.orderId, a) : null };
      }),
    );
  }

  @Post('payments/:id/refunds')
  @RequirePermission('finance.refunds.request')
  async requestRefund(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(RefundBody)) b: z.output<typeof RefundBody>,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.tx(p.tenantId, async (db) => {
      await db.$executeRaw`SELECT 1 FROM "Payment" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const pm = await db.payment.findUnique({
        where: { id },
        select: { amount: true, status: true, invoice: { select: { branchId: true, status: true, orderId: true } }, refunds: { where: { status: { not: 'REJECTED' } }, select: { amount: true } } },
      });
      if (!pm || !can(a, 'orders.read', pm.invoice.branchId) && !can(a, 'finance.invoices.read', pm.invoice.branchId)) throw AppError.notFound();
      if (!can(a, 'finance.refunds.request', pm.invoice.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تطلب استرداد في الفرع ده.');
      if (pm.invoice.status !== 'VOID' && pm.invoice.status !== 'REFUNDED') {
        throw AppError.conflict('REFUND_NOT_ALLOWED', 'الاسترداد متاح للطلبات الملغية بس. ألغِ الطلب الأول.');
      }
      if (pm.status !== 'SUCCEEDED' && pm.status !== 'PARTIALLY_REFUNDED') throw AppError.conflict('REFUND_NOT_ALLOWED', 'الدفعة دي مسترَدة بالكامل.');
      const left = pm.refunds.reduce((s, r) => s.minus(r.amount.toString()), new Decimal(pm.amount.toString()));
      if (new Decimal(b.amount).gt(left)) throw AppError.badRequest('REFUND_TOO_LARGE', `أقصى مبلغ ممكن يترد من الدفعة دي ${money(left)}.`, { refundable: money(left) });
      const r = await db.refund.create({ data: { tenantId: p.tenantId, paymentId: id, amount: b.amount, reason: b.reason, requestedById: p.userId }, select: { id: true, status: true } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'refund.request', entityType: 'Refund', entityId: r.id, metadata: { paymentId: id, amount: b.amount }, meta }, db);
      return { refund: r, order: pm.invoice.orderId ? await orderDetail(db, pm.invoice.orderId, a) : null };
    });
  }

  @Get('refunds')
  @RequirePermission('finance.refunds.request')
  async refunds(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(RefundsQuery)) q: z.output<typeof RefundsQuery>) {
    const scope = branchesWith(a, 'finance.refunds.request');
    return this.db.read(p.tenantId, async (db) => {
      const rows = await db.refund.findMany({
        where: { status: q.status, ...(scope === 'all' ? {} : { payment: { invoice: { branchId: { in: scope } } } }) },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true, amount: true, reason: true, status: true, createdAt: true, processedAt: true,
          requestedBy: { select: { id: true, fullNameAr: true } },
          approvedBy: { select: { id: true, fullNameAr: true } },
          payment: {
            select: {
              id: true, paymentNo: true, method: true, amount: true,
              invoice: { select: { invoiceNo: true, branchId: true, order: { select: { id: true, orderNo: true, patient: { select: { fullNameAr: true, patientNo: true } } } } } },
            },
          },
        },
      });
      return rows.map((r) => ({ ...r, amount: money(r.amount.toString()), payment: { ...r.payment, amount: money(r.payment.amount.toString()) } }));
    });
  }

  @Post('refunds/:id/approve')
  @HttpCode(200)
  @RequirePermission('finance.refunds.approve')
  async approve(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Meta() meta: RequestMeta) {
    assertFreshMfa(req);
    return this.db.tx(p.tenantId, async (db) => {
      const r = await this.pending(db, id, a);
      if (r.requestedById === p.userId) throw AppError.forbidden('SAME_PERSON', 'الاسترداد لازم يعتمده شخص غير اللي طلبه.');
      const inv = await lockInvoice(db, r.payment.invoiceId);
      if (r.payment.method === 'CASH') {
        const s = await db.cashSession.findFirst({ where: { branchId: inv.branchId, status: 'OPEN' }, select: { id: true } });
        if (!s) throw AppError.conflict('CASH_DRAWER_CLOSED', 'الفلوس هتطلع من خزنة الفرع، والخزنة مقفولة. افتحها الأول.');
      }
      await db.refund.update({ where: { id }, data: { status: 'PROCESSED', approvedById: p.userId, processedAt: new Date() } });
      const refunded = (await db.refund.findMany({ where: { paymentId: r.paymentId, status: 'PROCESSED' }, select: { amount: true } })).reduce((s, x) => s.plus(x.amount.toString()), new Decimal(0));
      await db.payment.update({ where: { id: r.paymentId }, data: { status: refunded.gte(r.payment.amount.toString()) ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } });
      const paid = new Decimal(inv.amountPaid.toString()).minus(r.amount.toString());
      await db.invoice.update({ where: { id: inv.id }, data: { amountPaid: money(paid), ...(paid.isZero() ? { status: 'REFUNDED' } : {}) } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'refund.approve', entityType: 'Refund', entityId: id, metadata: { amount: money(r.amount.toString()) }, meta }, db);
      return { status: 'PROCESSED' };
    });
  }

  @Post('refunds/:id/reject')
  @HttpCode(200)
  @RequirePermission('finance.refunds.approve')
  async reject(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RejectBody)) b: z.output<typeof RejectBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      await this.pending(db, id, a);
      await db.refund.update({ where: { id }, data: { status: 'REJECTED', approvedById: p.userId, processedAt: new Date() } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'refund.reject', entityType: 'Refund', entityId: id, metadata: { reason: b.reason }, meta }, db);
      return { status: 'REJECTED' };
    });
  }

  private async pending(db: TenantClient, id: string, a: Access) {
    await db.$executeRaw`SELECT 1 FROM "Refund" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const r = await db.refund.findUnique({
      where: { id },
      select: { id: true, paymentId: true, amount: true, status: true, requestedById: true, payment: { select: { invoiceId: true, method: true, amount: true, invoice: { select: { branchId: true } } } } },
    });
    if (!r) throw AppError.notFound();
    if (!can(a, 'finance.refunds.approve', r.payment.invoice.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تعتمد استرداد في الفرع ده.');
    if (r.status !== 'REQUESTED') throw AppError.conflict('REFUND_DONE', 'الطلب ده اتعامل معاه قبل كده.');
    return r;
  }
}

/** Row lock so two cashiers cannot pay the same balance at the same moment. */
async function lockInvoice(db: TenantClient, id: string) {
  await db.$executeRaw`SELECT 1 FROM "Invoice" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const inv = await db.invoice.findUnique({ where: { id }, select: { id: true, branchId: true, orderId: true, status: true, total: true, amountPaid: true, balanceDue: true } });
  if (!inv) throw AppError.notFound();
  return inv;
}
