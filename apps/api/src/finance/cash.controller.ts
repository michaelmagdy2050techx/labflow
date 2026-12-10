import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Amount, money, moneyOrNull } from '../common/money.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { DISCOUNT_LIMIT_KEY, discountLimit } from './billing-settings.js';
import { labClock } from './numbering.js';

const BranchQuery = z.object({ branchId: z.uuid() });
const OpenBody = z.object({ branchId: z.uuid(), openingFloat: Amount }).strict();
const CloseBody = z
  .object({
    countedCash: Amount,
    notes: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .optional()
      .transform((v) => v || null),
  })
  .strict();
const SettingsBody = z
  .object({ discountLimitPercent: z.string().trim().regex(/^(100|\d{1,2})(\.\d{1,2})?$/, 'نسبة من 0 لـ 100').refine((v) => new Decimal(v).lte(100), 'نسبة من 0 لـ 100') })
  .strict();

const sessionSelect = {
  id: true, branchId: true, status: true, currency: true, openingFloat: true, expectedCash: true, countedCash: true, variance: true,
  openedAt: true, closedAt: true, notes: true,
  openedBy: { select: { id: true, fullNameAr: true } },
  closedBy: { select: { id: true, fullNameAr: true } },
} as const;

/**
 * The branch cash drawer: opened with a float, every cash payment goes into the open drawer, and closing
 * compares the counted cash with what the system expects. One open drawer per branch.
 */
@ApiTags('finance')
@TenantRoute()
@Controller('v1')
export class CashController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get('cash-sessions')
  @RequirePermission('finance.cash')
  async list(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(BranchQuery)) q: z.output<typeof BranchQuery>) {
    if (!can(a, 'finance.cash', q.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشوف خزنة الفرع ده.');
    return this.db.read(p.tenantId, async (db) => {
      const rows = await db.cashSession.findMany({ where: { branchId: q.branchId }, orderBy: { openedAt: 'desc' }, take: 30, select: sessionSelect });
      const open = rows.find((r) => r.status === 'OPEN');
      return {
        current: open ? { ...out(open), ...(await totals(db, open)) } : null,
        history: rows.filter((r) => r.status !== 'OPEN').map(out),
      };
    });
  }

  @Post('cash-sessions/open')
  @RequirePermission('finance.cash')
  async open(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(OpenBody)) b: z.output<typeof OpenBody>, @Meta() meta: RequestMeta) {
    if (!can(a, 'finance.cash', b.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تفتح خزنة الفرع ده.');
    return this.db.tx(p.tenantId, async (db) => {
      const branch = await db.branch.findUnique({ where: { id: b.branchId }, select: { isActive: true } });
      if (!branch) throw AppError.badRequest('BRANCH_INVALID', 'الفرع مش موجود.');
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`cash:${b.branchId}`}, 0))`;
      if (await db.cashSession.count({ where: { branchId: b.branchId, status: 'OPEN' } })) throw AppError.conflict('CASH_DRAWER_OPEN', 'خزنة الفرع مفتوحة بالفعل.');
      const { currency } = await labClock(db);
      const s = await db.cashSession.create({ data: { tenantId: p.tenantId, branchId: b.branchId, currency, openingFloat: b.openingFloat, openedById: p.userId }, select: sessionSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'cash.open', entityType: 'CashSession', entityId: s.id, metadata: { openingFloat: b.openingFloat }, meta }, db);
      return { ...out(s), ...(await totals(db, s)) };
    });
  }

  @Post('cash-sessions/:id/close')
  @HttpCode(200)
  @RequirePermission('finance.cash')
  async close(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CloseBody)) b: z.output<typeof CloseBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      await db.$executeRaw`SELECT 1 FROM "CashSession" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const s = await db.cashSession.findUnique({ where: { id }, select: sessionSelect });
      if (!s || !can(a, 'finance.cash', s.branchId)) throw AppError.notFound();
      if (s.status !== 'OPEN') throw AppError.conflict('CASH_DRAWER_CLOSED', 'الخزنة دي اتقفلت قبل كده.');
      const t = await totals(db, s);
      const variance = new Decimal(b.countedCash).minus(t.expectedCash);
      const closed = await db.cashSession.update({
        where: { id },
        data: { status: 'CLOSED', expectedCash: t.expectedCash, countedCash: b.countedCash, variance: money(variance), closedById: p.userId, closedAt: new Date(), notes: b.notes },
        select: sessionSelect,
      });
      await this.audit.record(
        p.tenantId,
        { actorType: 'STAFF', actorId: p.userId, action: 'cash.close', entityType: 'CashSession', entityId: id, metadata: { expected: t.expectedCash, counted: b.countedCash, variance: money(variance) }, meta },
        db,
      );
      return { ...out(closed), ...t };
    });
  }

  @Get('settings/billing')
  @RequirePermission('orders.read')
  async settings(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, async (db) => ({ discountLimitPercent: (await discountLimit(db)).toString() }));
  }

  @Put('settings/billing')
  @RequirePermission('settings.manage')
  async setSettings(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(SettingsBody)) b: z.output<typeof SettingsBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const value = new Decimal(b.discountLimitPercent).toString();
      await db.tenantSetting.upsert({
        where: { tenantId_key: { tenantId: p.tenantId, key: DISCOUNT_LIMIT_KEY } },
        create: { tenantId: p.tenantId, key: DISCOUNT_LIMIT_KEY, value },
        update: { value },
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'settings.billing', entityType: 'TenantSetting', entityId: p.tenantId, metadata: { discountLimitPercent: value }, meta }, db);
      return { discountLimitPercent: value };
    });
  }
}

type Session = { id: string; branchId: string; openingFloat: { toString(): string }; openedAt: Date; closedAt: Date | null };

/** What went through the drawer: payments by method, cash refunds paid out, and the cash expected in it now. */
async function totals(db: TenantClient, s: Session) {
  const byMethod = await db.payment.groupBy({ by: ['method'], where: { cashSessionId: s.id, status: { in: ['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, _sum: { amount: true }, _count: true });
  // Payments by card etc. taken at this branch while the drawer was open, for the day's closing sheet.
  const other = await db.payment.groupBy({
    by: ['method'],
    where: { cashSessionId: null, invoice: { branchId: s.branchId }, paidAt: { gte: s.openedAt, ...(s.closedAt ? { lte: s.closedAt } : {}) } },
    _sum: { amount: true },
    _count: true,
  });
  const refunds = await db.refund.aggregate({
    where: { status: 'PROCESSED', payment: { method: 'CASH', invoice: { branchId: s.branchId } }, processedAt: { gte: s.openedAt, ...(s.closedAt ? { lte: s.closedAt } : {}) } },
    _sum: { amount: true },
  });
  const cashIn = new Decimal(byMethod.find((m) => m.method === 'CASH')?._sum.amount?.toString() ?? 0);
  const cashOut = new Decimal(refunds._sum.amount?.toString() ?? 0);
  return {
    payments: [...byMethod, ...other].map((m) => ({ method: m.method, count: m._count, amount: money(m._sum.amount?.toString() ?? 0) })),
    cashIn: money(cashIn),
    cashRefunds: money(cashOut),
    expectedCash: money(new Decimal(s.openingFloat.toString()).plus(cashIn).minus(cashOut)),
  };
}

function out<T extends { openingFloat: { toString(): string }; expectedCash: unknown; countedCash: unknown; variance: unknown }>(s: T) {
  return {
    ...s,
    openingFloat: money(s.openingFloat.toString()),
    expectedCash: moneyOrNull(s.expectedCash as never),
    countedCash: moneyOrNull(s.countedCash as never),
    variance: moneyOrNull(s.variance as never),
  };
}
