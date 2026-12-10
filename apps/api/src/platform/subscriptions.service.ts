import { Injectable, Logger } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AuditService } from '../audit/audit.service.js';
import { AppError } from '../common/app-error.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { EntitlementService } from '../entitlements/entitlements.service.js';
import type { LimitKey } from '../entitlements/feature-catalog.js';
import type { BillingInterval, TenantStatus } from '../generated/prisma/enums.js';
import { TenantResolver } from '../tenancy/tenant-resolver.service.js';
import { RbacService } from '../rbac/rbac.service.js';
import { BillingSettingsService } from './billing-settings.js';

/** Suspensions the platform applies automatically, and lifts automatically when the cause is fixed. */
export const AUTO_TRIAL = 'auto:trial_expired';
export const AUTO_NON_PAYMENT = 'auto:non_payment';

const DAY = 86_400_000;

export function addInterval(d: Date, interval: BillingInterval): Date {
  const r = new Date(d);
  const day = r.getUTCDate();
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + (interval === 'ANNUAL' ? 12 : 1));
  const last = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, last));
  return r;
}

/** Money with exactly two decimals, half-up. Never floats (docs/01 constraint). */
export const money = (v: Decimal.Value): string => new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

export interface Actor {
  platformUserId: string | null;
}

/**
 * Tenant lifecycle and subscription billing (docs/10 §5). Subscription.currentPeriodEnd means
 * "paid (or trial) through": paying a renewal in advance extends it.
 */
@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger('Subscriptions');

  constructor(
    private readonly db: PlatformDb,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly resolver: TenantResolver,
    private readonly settings: BillingSettingsService,
    private readonly rbac: RbacService,
    @InjectEnv() private readonly env: Env,
  ) {}

  // ---------------------------------------------------------------- approval

  async approve(tenantId: string, actor: Actor, opts: { planId?: string; trialDays?: number }): Promise<void> {
    const tenant = await this.db.tenant.findUnique({ where: { id: tenantId }, include: { tenantSettings: true } });
    if (!tenant) throw AppError.notFound();
    if (tenant.status !== 'PENDING_APPROVAL') throw AppError.conflict('TENANT_NOT_PENDING', 'المعمل ده مش في انتظار الموافقة.');

    const requestedCode = tenant.tenantSettings.find((s) => s.key === 'registration.requestedPlanCode')?.value;
    const plan = opts.planId
      ? await this.db.subscriptionPlan.findFirst({ where: { id: opts.planId, isActive: true } })
      : typeof requestedCode === 'string'
        ? await this.db.subscriptionPlan.findFirst({ where: { code: requestedCode, isActive: true } })
        : null;
    if (!plan) throw AppError.badRequest('PLAN_REQUIRED', 'اختار باقة فعّالة للمعمل.');

    const now = new Date();
    const trialDays = opts.trialDays ?? plan.trialDays;
    const trialEndsAt = new Date(now.getTime() + trialDays * DAY);
    const hostname = `${tenant.slug}.${this.env.TENANT_BASE_DOMAIN}`;

    await this.db.$transaction(async (tx) => {
      // conditional update: two admins approving at once cannot both succeed
      const won = await tx.tenant.updateMany({
        where: { id: tenantId, status: 'PENDING_APPROVAL' },
        data: { status: 'TRIAL', approvedAt: now, approvedById: actor.platformUserId },
      });
      if (won.count === 0) throw AppError.conflict('TENANT_NOT_PENDING', 'المعمل ده مش في انتظار الموافقة.');
      await tx.tenantDomain.create({ data: { tenantId, hostname, type: 'SUBDOMAIN', status: 'VERIFIED', isPrimary: true, verifiedAt: now } });
      await tx.tenantBranding.upsert({ where: { tenantId }, create: { tenantId }, update: {} });
      await tx.subscription.create({
        data: { tenantId, planId: plan.id, status: 'TRIALING', interval: 'MONTHLY', currentPeriodStart: now, currentPeriodEnd: trialEndsAt, trialEndsAt },
      });
      await this.rbac.assignOwners(tenantId, tx);
    });
    await this.rbac.invalidate(tenantId);
    await this.audit.platform({ platformUserId: actor.platformUserId, action: 'tenant.approve', targetTenantId: tenantId, metadata: { plan: plan.code, trialDays } });
    await this.refresh(tenantId);
  }

  async reject(tenantId: string, actor: Actor, reason: string): Promise<void> {
    const res = await this.db.tenant.updateMany({ where: { id: tenantId, status: 'PENDING_APPROVAL' }, data: { status: 'REJECTED', rejectionReason: reason } });
    if (res.count === 0) throw AppError.conflict('TENANT_NOT_PENDING', 'المعمل ده مش في انتظار الموافقة.');
    await this.audit.platform({ platformUserId: actor.platformUserId, action: 'tenant.reject', targetTenantId: tenantId, metadata: { reason } });
  }

  async suspend(tenantId: string, actor: Actor, reason: string): Promise<void> {
    const res = await this.db.tenant.updateMany({
      where: { id: tenantId, status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE'] } },
      data: { status: 'SUSPENDED', suspendedAt: new Date(), suspensionReason: `manual:${reason}` },
    });
    if (res.count === 0) throw AppError.conflict('TENANT_NOT_SUSPENDABLE', 'المعمل مش في حالة تسمح بالإيقاف.');
    await this.audit.platform({ platformUserId: actor.platformUserId, action: 'tenant.suspend', targetTenantId: tenantId, metadata: { reason } });
    await this.refresh(tenantId);
  }

  /** Lifts a suspension. The status returns to what the subscription supports. */
  async reactivate(tenantId: string, actor: Actor): Promise<void> {
    const tenant = await this.db.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw AppError.notFound();
    if (tenant.status !== 'SUSPENDED') throw AppError.conflict('TENANT_NOT_SUSPENDED', 'المعمل مش موقوف.');
    const sub = await this.current(tenantId);
    const status = sub ? this.tenantStatusFor(sub.status) : null;
    if (!status || status === 'SUSPENDED') {
      throw AppError.conflict('SUBSCRIPTION_NOT_ACTIVE', 'الاشتراك منتهي. سجّل دفعة أو مدّ التجربة الأول.');
    }
    await this.db.tenant.update({ where: { id: tenantId }, data: { status, suspendedAt: null, suspensionReason: null } });
    await this.audit.platform({ platformUserId: actor.platformUserId, action: 'tenant.reactivate', targetTenantId: tenantId });
    await this.refresh(tenantId);
  }

  // ---------------------------------------------------------------- plan changes

  async extendTrial(tenantId: string, actor: Actor, days: number): Promise<void> {
    const sub = await this.current(tenantId);
    if (!sub || !['TRIALING', 'EXPIRED'].includes(sub.status) || !sub.trialEndsAt) {
      throw AppError.conflict('NOT_IN_TRIAL', 'المعمل مش في فترة تجربة.');
    }
    const base = sub.trialEndsAt > new Date() ? sub.trialEndsAt : new Date();
    const trialEndsAt = new Date(base.getTime() + days * DAY);
    await this.db.subscription.update({ where: { id: sub.id }, data: { status: 'TRIALING', trialEndsAt, currentPeriodEnd: trialEndsAt } });
    await this.liftAutoSuspension(tenantId, 'TRIAL');
    await this.audit.platform({ platformUserId: actor.platformUserId, action: 'subscription.extend_trial', targetTenantId: tenantId, metadata: { days } });
    await this.refresh(tenantId);
  }

  /** Switches the plan now. A plan whose limits are below current usage is refused (docs/10 §5). */
  async changePlan(tenantId: string, actor: Actor, planId: string): Promise<void> {
    const sub = await this.current(tenantId);
    if (!sub) throw AppError.conflict('NO_SUBSCRIPTION', 'المعمل مالوش اشتراك.');
    const plan = await this.db.subscriptionPlan.findFirst({ where: { id: planId, isActive: true }, include: { entitlements: true } });
    if (!plan) throw AppError.notFound('PLAN_NOT_FOUND', 'الباقة مش موجودة.');

    const usage = await this.usage(tenantId);
    const blocked: { feature: LimitKey; limit: string; usage: number }[] = [];
    for (const [feature, used] of Object.entries(usage) as [LimitKey, number][]) {
      const e = plan.entitlements.find((x) => x.featureKey === feature);
      const limit = !e?.enabled ? 0n : e.limitValue;
      if (limit !== null && BigInt(used) > limit) blocked.push({ feature, limit: limit.toString(), usage: used });
    }
    if (blocked.length) throw AppError.conflict('USAGE_EXCEEDS_PLAN', 'استخدام المعمل الحالي أكبر من حدود الباقة دي.', blocked);

    await this.db.subscription.update({ where: { id: sub.id }, data: { planId: plan.id, scheduledPlanId: null } });
    await this.audit.platform({ platformUserId: actor.platformUserId, action: 'subscription.change_plan', targetTenantId: tenantId, metadata: { from: sub.plan.code, to: plan.code } });
    await this.refresh(tenantId);
  }

  async usage(tenantId: string): Promise<Partial<Record<LimitKey, number>>> {
    const [branches, users] = await Promise.all([
      this.db.branch.count({ where: { tenantId, isActive: true } }),
      this.db.user.count({ where: { tenantId, isActive: true } }),
    ]);
    return { 'limit.branches': branches, 'limit.users': users };
  }

  // ---------------------------------------------------------------- invoices & payments

  /** One OPEN invoice per subscription at a time: pay it (or void it) before issuing another. */
  async issueInvoice(tenantId: string, actor: Actor, interval?: BillingInterval, now = new Date()): Promise<{ id: string; number: string }> {
    const sub = await this.current(tenantId);
    if (!sub) throw AppError.conflict('NO_SUBSCRIPTION', 'المعمل مالوش اشتراك.');
    const tenant = await this.db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { currency: true } });
    const iv = interval ?? sub.interval;
    const price = await this.db.planPrice.findFirst({ where: { planId: sub.planId, interval: iv, currency: tenant.currency, isActive: true } });
    if (!price) throw AppError.conflict('PRICE_NOT_SET', 'مفيش سعر فعّال للباقة دي بالعملة والمدة دي.');

    const renewing = sub.status === 'ACTIVE' && sub.currentPeriodEnd > now;
    const periodStart = renewing ? sub.currentPeriodEnd : now;
    const periodEnd = addInterval(periodStart, iv);
    const open = await this.db.subscriptionInvoice.findFirst({ where: { subscriptionId: sub.id, status: 'OPEN' } });
    if (open) throw AppError.conflict('INVOICE_ALREADY_OPEN', 'فيه فاتورة مفتوحة للاشتراك ده. سجّل دفعها الأول.', { invoiceId: open.id });

    const settings = await this.settings.get();
    const subtotal = money(price.amount.toString());
    const tax = money(new Decimal(subtotal).mul(settings.taxRatePercent).div(100));
    const total = money(new Decimal(subtotal).add(tax));
    const [{ nextval }] = await this.db.$queryRaw<[{ nextval: bigint }]>`SELECT nextval('subscription_invoice_seq')`;
    const number = `LF-${now.getUTCFullYear()}-${nextval.toString().padStart(6, '0')}`;

    const inv = await this.db.subscriptionInvoice.create({
      data: {
        tenantId,
        subscriptionId: sub.id,
        number,
        status: 'OPEN',
        currency: tenant.currency,
        subtotal,
        taxTotal: tax,
        total,
        periodStart,
        periodEnd,
        issuedAt: now,
        dueAt: new Date(now.getTime() + settings.invoiceDueDays * DAY),
        lines: [{ description: `${sub.plan.nameEn} (${iv.toLowerCase()})`, quantity: 1, unitAmount: subtotal, amount: subtotal, priceId: price.id }],
      },
    });
    await this.db.subscription.update({ where: { id: sub.id }, data: { priceId: price.id, interval: iv } });
    await this.audit.platform({ platformUserId: actor.platformUserId, action: 'invoice.issue', targetTenantId: tenantId, entityType: 'SubscriptionInvoice', entityId: inv.id, metadata: { number, total } });
    return { id: inv.id, number };
  }

  /** Records a payment received outside a gateway (bank transfer, cash). Reference must be unique. */
  async recordPayment(invoiceId: string, actor: Actor, p: { amount: string; reference: string; paidAt?: Date }): Promise<void> {
    const inv = await this.db.subscriptionInvoice.findUnique({ where: { id: invoiceId } });
    if (!inv) throw AppError.notFound();
    if (inv.status !== 'OPEN') throw AppError.conflict('INVOICE_NOT_OPEN', 'الفاتورة مش مفتوحة.');
    const amount = new Decimal(p.amount);
    if (amount.lte(0)) throw AppError.badRequest('AMOUNT_INVALID', 'المبلغ لازم يكون أكبر من صفر.');
    const paidSoFar = new Decimal(inv.amountPaid.toString()).add(amount);
    const total = new Decimal(inv.total.toString());
    if (paidSoFar.gt(total)) throw AppError.conflict('OVERPAYMENT', 'المبلغ أكبر من الباقي على الفاتورة.', { remaining: money(total.sub(inv.amountPaid.toString())) });
    const paidAt = p.paidAt ?? new Date();
    const fullyPaid = paidSoFar.eq(total);

    await this.db.$transaction(async (tx) => {
      await tx.subscriptionPayment.create({
        data: { tenantId: inv.tenantId, invoiceId, provider: 'MANUAL_TRANSFER', providerRef: p.reference, amount: money(amount), currency: inv.currency, status: 'SUCCEEDED', paidAt, recordedById: actor.platformUserId },
      });
      const updated = await tx.subscriptionInvoice.updateMany({
        where: { id: invoiceId, status: 'OPEN', amountPaid: inv.amountPaid },
        data: { amountPaid: money(paidSoFar), ...(fullyPaid ? { status: 'PAID', paidAt } : {}) },
      });
      if (updated.count === 0) throw AppError.conflict('INVOICE_CHANGED', 'الفاتورة اتعدلت في نفس الوقت. جرب تاني.');
      if (fullyPaid && inv.subscriptionId && inv.periodStart && inv.periodEnd) {
        const sub = await tx.subscription.findUniqueOrThrow({ where: { id: inv.subscriptionId } });
        const contiguous = sub.status === 'ACTIVE' && inv.periodStart.getTime() <= sub.currentPeriodEnd.getTime();
        await tx.subscription.update({
          where: { id: sub.id },
          data: contiguous
            ? { currentPeriodEnd: inv.periodEnd > sub.currentPeriodEnd ? inv.periodEnd : sub.currentPeriodEnd }
            : { status: 'ACTIVE', currentPeriodStart: inv.periodStart, currentPeriodEnd: inv.periodEnd, graceEndsAt: null },
        });
      }
    });
    await this.audit.platform({ platformUserId: actor.platformUserId, action: 'invoice.payment', targetTenantId: inv.tenantId, entityType: 'SubscriptionInvoice', entityId: invoiceId, metadata: { amount: money(amount), fullyPaid } });
    if (fullyPaid) {
      await this.liftAutoSuspension(inv.tenantId, 'ACTIVE');
      await this.refresh(inv.tenantId);
    }
  }

  // ---------------------------------------------------------------- daily lifecycle

  /** Idempotent; safe to run hourly. `now` is injectable for tests. */
  async runLifecycle(now = new Date()): Promise<Record<string, number>> {
    const s = await this.settings.get();
    const counts = { trialsExpired: 0, invoicesIssued: 0, pastDue: 0, grace: 0, suspended: 0 };

    for (const sub of await this.db.subscription.findMany({ where: { status: 'TRIALING', trialEndsAt: { lte: now } } })) {
      if (!(await this.transition(sub.id, 'TRIALING', { status: 'EXPIRED' }))) continue;
      await this.autoSuspend(sub.tenantId, AUTO_TRIAL, ['TRIAL']);
      counts.trialsExpired++;
    }

    const renewFrom = new Date(now.getTime() + s.invoiceLeadDays * DAY);
    for (const sub of await this.db.subscription.findMany({ where: { status: 'ACTIVE', currentPeriodEnd: { lte: renewFrom, gt: now } } })) {
      const exists = await this.db.subscriptionInvoice.count({ where: { subscriptionId: sub.id, periodStart: sub.currentPeriodEnd, status: { in: ['OPEN', 'PAID'] } } });
      if (exists) continue;
      try {
        await this.issueInvoice(sub.tenantId, { platformUserId: null }, undefined, now);
        counts.invoicesIssued++;
      } catch (e) {
        this.logger.warn(`renewal invoice for tenant ${sub.tenantId} not issued: ${e instanceof Error ? e.message : e}`);
      }
    }

    for (const sub of await this.db.subscription.findMany({ where: { status: 'ACTIVE', currentPeriodEnd: { lte: now } } })) {
      if (!(await this.transition(sub.id, 'ACTIVE', { status: 'PAST_DUE' }))) continue;
      await this.db.tenant.updateMany({ where: { id: sub.tenantId, status: 'ACTIVE' }, data: { status: 'PAST_DUE' } });
      counts.pastDue++;
    }

    const pastDueCutoff = new Date(now.getTime() - s.pastDueDays * DAY);
    for (const sub of await this.db.subscription.findMany({ where: { status: 'PAST_DUE', currentPeriodEnd: { lte: pastDueCutoff } } })) {
      if (await this.transition(sub.id, 'PAST_DUE', { status: 'GRACE', graceEndsAt: new Date(now.getTime() + s.graceDays * DAY) })) counts.grace++;
    }

    for (const sub of await this.db.subscription.findMany({ where: { status: 'GRACE', graceEndsAt: { lte: now } } })) {
      if (!(await this.transition(sub.id, 'GRACE', { status: 'SUSPENDED' }))) continue;
      await this.autoSuspend(sub.tenantId, AUTO_NON_PAYMENT, ['ACTIVE', 'PAST_DUE']);
      counts.suspended++;
    }
    return counts;
  }

  // ---------------------------------------------------------------- helpers

  current(tenantId: string) {
    return this.db.subscription.findFirst({ where: { tenantId }, orderBy: { createdAt: 'desc' }, include: { plan: true } });
  }

  private tenantStatusFor(s: string): TenantStatus | null {
    switch (s) {
      case 'TRIALING': return 'TRIAL';
      case 'ACTIVE': return 'ACTIVE';
      case 'PAST_DUE':
      case 'GRACE': return 'PAST_DUE';
      case 'CANCELLED': return 'CANCELLED';
      default: return 'SUSPENDED';
    }
  }

  private async transition(subId: string, from: string, data: Record<string, unknown>): Promise<boolean> {
    const r = await this.db.subscription.updateMany({ where: { id: subId, status: from as never }, data });
    if (r.count === 0) return false;
    const sub = await this.db.subscription.findUniqueOrThrow({ where: { id: subId } });
    await this.audit.platform({ platformUserId: null, action: `subscription.${String(data['status']).toLowerCase()}`, targetTenantId: sub.tenantId });
    await this.refresh(sub.tenantId);
    return true;
  }

  private async autoSuspend(tenantId: string, reason: string, from: TenantStatus[]): Promise<void> {
    await this.db.tenant.updateMany({ where: { id: tenantId, status: { in: from } }, data: { status: 'SUSPENDED', suspendedAt: new Date(), suspensionReason: reason } });
    await this.refresh(tenantId);
  }

  /** Only suspensions the platform applied automatically are lifted by payment or trial extension. */
  private async liftAutoSuspension(tenantId: string, to: TenantStatus): Promise<void> {
    await this.db.tenant.updateMany({
      where: { id: tenantId, OR: [{ status: 'SUSPENDED', suspensionReason: { in: [AUTO_TRIAL, AUTO_NON_PAYMENT] } }, { status: { in: ['TRIAL', 'PAST_DUE'] } }] },
      data: { status: to, suspendedAt: null, suspensionReason: null },
    });
  }

  private async refresh(tenantId: string): Promise<void> {
    await this.entitlements.invalidate(tenantId);
    const domains = await this.db.tenantDomain.findMany({ where: { tenantId }, select: { hostname: true } });
    await this.resolver.invalidate(domains.map((d) => d.hostname));
  }
}
