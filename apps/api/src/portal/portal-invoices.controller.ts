import { Controller, Get, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { AuditService } from '../audit/audit.service.js';
import { Public } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { money } from '../common/money.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { RequireFeature } from '../entitlements/entitlements.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { CurrentPatient, PatientGuard, type PatientPrincipal } from './patient-session.js';
import { linkedIds } from './people.js';

const m = (v: { toString(): string }) => money(v.toString());

/** A payment that really took money, including ones later refunded in part or in full. */
const TOOK_MONEY = ['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'] as const;

/**
 * The bills of the people linked to the account: what was charged, what was paid and what came back. Read-only;
 * paying happens at the lab. Staff names, internal references and the lab's reasons for voids and refunds stay out.
 */
@Public()
@ApiTags('patient-portal')
@TenantRoute()
@RequireFeature('module.online_booking')
@UseGuards(PatientGuard)
@Controller('v1/portal/invoices')
export class PortalInvoicesController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  list(@CurrentPatient() p: PatientPrincipal) {
    return this.db.read(p.tenantId, async (db) => {
      const ids = await linkedIds(db, p.accountId);
      const rows = await db.invoice.findMany({
        where: { patientId: { in: ids }, status: { not: 'DRAFT' } },
        orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }],
        take: 100,
        select: {
          id: true, invoiceNo: true, status: true, currency: true, total: true, amountPaid: true, balanceDue: true, issuedAt: true, createdAt: true,
          patient: { select: { id: true, fullNameAr: true } },
          branch: { select: { nameAr: true } },
          order: { select: { orderNo: true } },
        },
      });
      // what is still owed, per currency, so a lab that changed currency never adds two together
      const owed = new Map<string, Decimal>();
      for (const r of rows) {
        if ((r.status === 'ISSUED' || r.status === 'PARTIALLY_PAID') && new Decimal(r.balanceDue.toString()).gt(0)) {
          owed.set(r.currency, (owed.get(r.currency) ?? new Decimal(0)).plus(r.balanceDue.toString()));
        }
      }
      return {
        items: rows.map(({ total, amountPaid, balanceDue, issuedAt, createdAt, order, ...r }) => ({
          ...r, orderNo: order?.orderNo ?? null, date: issuedAt ?? createdAt, total: m(total), amountPaid: m(amountPaid), balanceDue: m(balanceDue),
        })),
        outstanding: [...owed].map(([currency, amount]) => ({ currency, amount: money(amount) })),
      };
    });
  }

  @Get(':id')
  detail(@CurrentPatient() p: PatientPrincipal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const ids = await linkedIds(db, p.accountId);
      const inv = await db.invoice.findFirst({
        where: { id, patientId: { in: ids }, status: { not: 'DRAFT' } },
        select: {
          id: true, invoiceNo: true, status: true, currency: true, subtotal: true, discountTotal: true, taxTotal: true, total: true,
          amountPaid: true, balanceDue: true, issuedAt: true, createdAt: true, voidedAt: true,
          patient: { select: { fullNameAr: true, patientNo: true } },
          branch: { select: { nameAr: true, addressAr: true, phone: true } },
          order: { select: { id: true, orderNo: true, reports: { where: { status: { not: 'REVOKED' }, releasedAt: { not: null } }, select: { id: true }, take: 1 } } },
          invoiceLines: { orderBy: { id: 'asc' }, select: { description: true, quantity: true, unitPrice: true, discount: true, lineTotal: true } },
          payments: {
            where: { status: { in: [...TOOK_MONEY] } },
            orderBy: { createdAt: 'asc' },
            select: {
              paymentNo: true, method: true, amount: true, paidAt: true,
              refunds: { where: { status: 'PROCESSED' }, orderBy: { processedAt: 'asc' }, select: { amount: true, processedAt: true } },
            },
          },
        },
      });
      if (!inv) throw AppError.notFound('INVOICE_NOT_FOUND', 'الفاتورة مش موجودة.');
      const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true, nameEn: true } });
      await this.audit.record(p.tenantId, { actorType: 'PATIENT', actorId: p.accountId, action: 'invoice.view', entityType: 'Invoice', entityId: inv.id, metadata: { via: 'portal' }, meta }, db);
      const { order, invoiceLines, payments, issuedAt, createdAt, ...x } = inv;
      return {
        ...x,
        lab,
        date: issuedAt ?? createdAt,
        subtotal: m(x.subtotal), discountTotal: m(x.discountTotal), taxTotal: m(x.taxTotal), total: m(x.total), amountPaid: m(x.amountPaid), balanceDue: m(x.balanceDue),
        order: order ? { id: order.id, orderNo: order.orderNo, resultReady: order.reports.length > 0 } : null,
        lines: invoiceLines.map((l) => ({
          description: l.description, quantity: new Decimal(l.quantity.toString()).toString(), unitPrice: m(l.unitPrice), discount: m(l.discount), lineTotal: m(l.lineTotal),
        })),
        payments: payments.map(({ refunds, ...pm }) => ({ ...pm, amount: m(pm.amount) })),
        refunds: payments.flatMap((pm) => pm.refunds.map((r) => ({ paymentNo: pm.paymentNo, amount: m(r.amount), processedAt: r.processedAt }))),
      };
    });
  }
}
