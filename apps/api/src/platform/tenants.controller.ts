import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { PlatformPrincipal } from '../auth/auth.types.js';
import { CurrentPlatformUser, RequirePlatformRoles } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { type Page, PageQuery } from '../common/pagination.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { EntitlementService } from '../entitlements/entitlements.service.js';
import { FEATURE_KEYS } from '../entitlements/feature-catalog.js';
import { TenantStatus } from '../generated/prisma/enums.js';
import { PlatformRoute } from '../tenancy/surface.js';
import { money, SubscriptionsService } from './subscriptions.service.js';

const ListQuery = PageQuery.extend({
  status: z.enum(Object.values(TenantStatus) as [TenantStatus, ...TenantStatus[]]).optional(),
  q: z.string().trim().max(100).optional(),
}).strict();
const ApproveBody = z.object({ planId: z.uuid().optional(), trialDays: z.number().int().min(0).max(90).optional() }).strict();
const ReasonBody = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
const SubscriptionBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('change_plan'), planId: z.uuid() }).strict(),
  z.object({ action: z.literal('extend_trial'), days: z.number().int().min(1).max(90) }).strict(),
]);
const OverrideBody = z
  .object({ enabled: z.boolean(), limitValue: z.string().regex(/^\d{1,15}$/).nullable(), reason: z.string().trim().min(3).max(500), expiresAt: z.coerce.date().nullable() })
  .strict();
const InvoiceBody = z.object({ interval: z.enum(['MONTHLY', 'ANNUAL']).optional() }).strict();
const PaymentBody = z
  .object({ amount: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/), reference: z.string().trim().min(3).max(100), paidAt: z.coerce.date().optional() })
  .strict();

const actor = (p: PlatformPrincipal) => ({ platformUserId: p.platformUserId });

/** Lab accounts as the platform sees them. No patient data is exposed here (docs/09). */
@ApiTags('platform-tenants')
@PlatformRoute()
@Controller('v1/platform')
export class TenantsController {
  constructor(
    private readonly db: PlatformDb,
    private readonly subs: SubscriptionsService,
    private readonly entitlements: EntitlementService,
    private readonly audit: AuditService,
  ) {}

  /** Counts for the console home: labs by status and money still owed on open invoices, per currency. */
  @Get('overview')
  async overview() {
    const [byStatus, open] = await Promise.all([
      this.db.tenant.groupBy({ by: ['status'], _count: { _all: true } }),
      this.db.subscriptionInvoice.findMany({ where: { status: 'OPEN' }, select: { total: true, amountPaid: true, currency: true } }),
    ]);
    const owed = new Map<string, Decimal>();
    for (const i of open) owed.set(i.currency, (owed.get(i.currency) ?? new Decimal(0)).add(i.total.toString()).sub(i.amountPaid.toString()));
    return {
      tenants: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])),
      openInvoices: open.length,
      outstanding: [...owed].map(([currency, amount]) => ({ currency, amount: money(amount) })),
    };
  }

  @Get('tenants')
  async list(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>): Promise<Page<unknown>> {
    const where = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ nameAr: { contains: q.q, mode: 'insensitive' as const } }, { nameEn: { contains: q.q, mode: 'insensitive' as const } }, { slug: { contains: q.q.toLowerCase() } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.tenant.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: {
          id: true, slug: true, nameAr: true, nameEn: true, status: true, createdAt: true, contactEmail: true,
          tenantDomains: { where: { isPrimary: true }, select: { hostname: true } },
          subscriptions: { orderBy: { createdAt: 'desc' }, take: 1, select: { status: true, currentPeriodEnd: true, trialEndsAt: true, plan: { select: { code: true, nameEn: true } } } },
          _count: { select: { branches: true } },
        },
      }),
      this.db.tenant.count({ where }),
    ]);
    const items = rows.map(({ tenantDomains, subscriptions, _count, ...t }) => ({
      ...t,
      primaryHost: tenantDomains[0]?.hostname ?? null,
      subscription: subscriptions[0] ?? null,
      branches: _count.branches,
    }));
    return { items, page: q.page, pageSize: q.pageSize, total };
  }

  @Get('tenants/:id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const t = await this.db.tenant.findUnique({
      where: { id },
      include: {
        tenantDomains: { orderBy: { createdAt: 'asc' } },
        tenantSettings: { where: { key: { startsWith: 'registration.' } } },
        users: { where: { isOwner: true }, select: { id: true, fullNameAr: true, email: true, phone: true, isActive: true } },
      },
    });
    if (!t) throw AppError.notFound();
    const sub = await this.subs.current(id);
    const overrides = await this.db.tenantEntitlementOverride.findMany({ where: { tenantId: id } });
    return {
      ...t,
      subscription: sub && { ...sub, plan: { id: sub.plan.id, code: sub.plan.code, nameAr: sub.plan.nameAr, nameEn: sub.plan.nameEn } },
      usage: await this.subs.usage(id),
      entitlements: await this.entitlements.forTenant(id),
      overrides: overrides.map((o) => ({ ...o, limitValue: o.limitValue === null ? null : o.limitValue.toString() })),
    };
  }

  @Post('tenants/:id/approve')
  @HttpCode(204)
  @RequirePlatformRoles('SUPER_ADMIN')
  async approve(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ApproveBody)) b: z.infer<typeof ApproveBody>, @CurrentPlatformUser() p: PlatformPrincipal): Promise<void> {
    await this.subs.approve(id, actor(p), b);
  }

  @Post('tenants/:id/reject')
  @HttpCode(204)
  @RequirePlatformRoles('SUPER_ADMIN')
  async reject(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReasonBody)) b: z.infer<typeof ReasonBody>, @CurrentPlatformUser() p: PlatformPrincipal): Promise<void> {
    await this.subs.reject(id, actor(p), b.reason);
  }

  @Post('tenants/:id/suspend')
  @HttpCode(204)
  @RequirePlatformRoles('SUPER_ADMIN')
  async suspend(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReasonBody)) b: z.infer<typeof ReasonBody>, @CurrentPlatformUser() p: PlatformPrincipal): Promise<void> {
    await this.subs.suspend(id, actor(p), b.reason);
  }

  @Post('tenants/:id/reactivate')
  @HttpCode(204)
  @RequirePlatformRoles('SUPER_ADMIN')
  async reactivate(@Param('id', ParseUUIDPipe) id: string, @CurrentPlatformUser() p: PlatformPrincipal): Promise<void> {
    await this.subs.reactivate(id, actor(p));
  }

  @Put('tenants/:id/subscription')
  @HttpCode(204)
  @RequirePlatformRoles('SUPER_ADMIN', 'BILLING')
  async subscription(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SubscriptionBody)) b: z.infer<typeof SubscriptionBody>, @CurrentPlatformUser() p: PlatformPrincipal): Promise<void> {
    if (b.action === 'change_plan') await this.subs.changePlan(id, actor(p), b.planId);
    else await this.subs.extendTrial(id, actor(p), b.days);
  }

  @Put('tenants/:id/overrides/:featureKey')
  @RequirePlatformRoles('SUPER_ADMIN')
  async setOverride(@Param('id', ParseUUIDPipe) id: string, @Param('featureKey') featureKey: string, @Body(new ZodPipe(OverrideBody)) b: z.infer<typeof OverrideBody>, @CurrentPlatformUser() p: PlatformPrincipal) {
    if (!FEATURE_KEYS.has(featureKey)) throw AppError.notFound('UNKNOWN_FEATURE', 'الميزة مش معروفة.');
    await this.db.tenant.findUniqueOrThrow({ where: { id } });
    const data = { enabled: b.enabled, limitValue: b.limitValue === null ? null : BigInt(b.limitValue), reason: b.reason, expiresAt: b.expiresAt, grantedById: p.platformUserId };
    await this.db.tenantEntitlementOverride.upsert({ where: { tenantId_featureKey: { tenantId: id, featureKey } }, create: { tenantId: id, featureKey, ...data }, update: data });
    await this.audit.platform({ platformUserId: p.platformUserId, action: 'tenant.override.set', targetTenantId: id, metadata: { featureKey, enabled: b.enabled, limitValue: b.limitValue, reason: b.reason } });
    await this.entitlements.invalidate(id);
    return this.entitlements.forTenant(id);
  }

  @Delete('tenants/:id/overrides/:featureKey')
  @HttpCode(204)
  @RequirePlatformRoles('SUPER_ADMIN')
  async deleteOverride(@Param('id', ParseUUIDPipe) id: string, @Param('featureKey') featureKey: string, @CurrentPlatformUser() p: PlatformPrincipal): Promise<void> {
    await this.db.tenantEntitlementOverride.deleteMany({ where: { tenantId: id, featureKey } });
    await this.audit.platform({ platformUserId: p.platformUserId, action: 'tenant.override.delete', targetTenantId: id, metadata: { featureKey } });
    await this.entitlements.invalidate(id);
  }

  @Get('tenants/:id/invoices')
  @RequirePlatformRoles('SUPER_ADMIN', 'BILLING')
  async invoices(@Param('id', ParseUUIDPipe) id: string) {
    const rows = await this.db.subscriptionInvoice.findMany({ where: { tenantId: id }, orderBy: { createdAt: 'desc' }, include: { payments: true } });
    return rows.map((r) => ({
      ...r,
      subtotal: money(r.subtotal.toString()), taxTotal: money(r.taxTotal.toString()), total: money(r.total.toString()), amountPaid: money(r.amountPaid.toString()),
      payments: r.payments.map((x) => ({ ...x, amount: money(x.amount.toString()) })),
    }));
  }

  @Post('tenants/:id/invoices')
  @RequirePlatformRoles('SUPER_ADMIN', 'BILLING')
  issue(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(InvoiceBody)) b: z.infer<typeof InvoiceBody>, @CurrentPlatformUser() p: PlatformPrincipal) {
    return this.subs.issueInvoice(id, actor(p), b.interval);
  }

  @Post('invoices/:id/payments')
  @HttpCode(204)
  @RequirePlatformRoles('SUPER_ADMIN', 'BILLING')
  async pay(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PaymentBody)) b: z.infer<typeof PaymentBody>, @CurrentPlatformUser() p: PlatformPrincipal): Promise<void> {
    await this.subs.recordPayment(id, actor(p), b);
  }
}
