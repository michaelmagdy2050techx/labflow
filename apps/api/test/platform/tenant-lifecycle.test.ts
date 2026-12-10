import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EntitlementService } from '../../src/entitlements/entitlements.service.js';
import { SubscriptionsService } from '../../src/platform/subscriptions.service.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { platformClient } from '../helpers/platform.js';
import { emailCode, unusedVerification } from '../helpers/registration.js';
import { staffSignIn } from '../helpers/staff.js';
import { seedBranch } from '../helpers/tenants.js';

const DAY = 86_400_000;
const MARKETING = 'lab.test';

const registration = (slug: string, planCode: string) => ({
  lab: {
    nameAr: 'معمل التجربة',
    nameEn: 'Trial Lab',
    legalName: 'Trial Lab LLC',
    slug,
    city: 'Cairo',
    contactEmail: `contact@${slug}.test`,
    contactPhone: '01012345678',
  },
  owner: { fullNameAr: 'صاحب المعمل', email: `owner@${slug}.test`, phone: '01098765432', password: 'owner password 123' },
  planCode,
  emailVerification: unusedVerification,
  acceptTerms: true as const,
});

/**
 * End to end: plan setup → public registration → approval → trial → expiry → invoice → payment →
 * renewal lapse → grace → suspension.
 */
describe('tenant registration, subscription and lifecycle', () => {
  let t: TestApp;
  let admin: HostClient;
  let subs: SubscriptionsService;
  let planId: string;
  let smallPlanId: string;
  const PLAN = `PRO_${Date.now() % 100000}`;

  beforeAll(async () => {
    t = await createTestApp();
    subs = t.app.get(SubscriptionsService);
    admin = await platformClient(t);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    // rate-limit and cache keys only; sessions live in Postgres
    const keys = await t.redis.keys('rl:*');
    if (keys.length) await t.redis.del(...keys);
  });

  async function tenantBySlug(slug: string) {
    return t.platformDb.tenant.findUniqueOrThrow({ where: { slug } });
  }

  describe('plans (console)', () => {
    it('creates a plan with prices and an entitlement matrix', async () => {
      const plan = await admin.post('/api/v1/platform/plans', { code: PLAN, nameAr: 'احترافي', nameEn: 'Professional', trialDays: 14, isPublic: true, isActive: true, sortOrder: 2 });
      expect(plan.status).toBe(201);
      planId = plan.body.id;

      await admin.post(`/api/v1/platform/plans/${planId}/prices`, { interval: 'MONTHLY', currency: 'EGP', amount: '1400' });
      const price = await admin.post(`/api/v1/platform/plans/${planId}/prices`, { interval: 'MONTHLY', currency: 'EGP', amount: '1500.5' });
      expect(price.body.amount).toBe('1500.50');
      // and a third time: history keeps every old price
      await admin.post(`/api/v1/platform/plans/${planId}/prices`, { interval: 'MONTHLY', currency: 'EGP', amount: '1500' });
      const prices = await t.platformDb.planPrice.findMany({ where: { planId } });
      expect(prices.filter((p) => p.isActive).map((p) => p.amount.toString())).toEqual(['1500']);
      expect(prices).toHaveLength(3);

      const matrix = await admin.put(`/api/v1/platform/plans/${planId}/entitlements`, [
        { featureKey: 'limit.branches', enabled: true, limitValue: '3' },
        { featureKey: 'limit.users', enabled: true, limitValue: '20' },
        { featureKey: 'module.home_collection', enabled: true, limitValue: null },
      ]);
      expect(matrix.status).toBe(200);
      expect(matrix.body.entitlements).toHaveLength(3);

      const bad = await admin.put(`/api/v1/platform/plans/${planId}/entitlements`, [{ featureKey: 'module.made_up', enabled: true, limitValue: null }]);
      expect(bad.body.error.code).toBe('UNKNOWN_FEATURE');

      const small = await admin.post('/api/v1/platform/plans', { code: `${PLAN}_S`, nameAr: 'صغير', nameEn: 'Small', trialDays: 14, isPublic: false, isActive: true, sortOrder: 1 });
      smallPlanId = small.body.id;
      await admin.put(`/api/v1/platform/plans/${smallPlanId}/entitlements`, [{ featureKey: 'limit.branches', enabled: true, limitValue: '1' }]);
    });

    it('lets only SUPER_ADMIN change plans', async () => {
      const billing = await platformClient(t, 'BILLING');
      const r = await billing.post('/api/v1/platform/plans', { code: 'NOPE', nameAr: 'x', nameEn: 'x', trialDays: 0, isPublic: false, isActive: false, sortOrder: 9 });
      expect(r.status).toBe(403);
    });

    it('publishes public plans on the marketing host only', async () => {
      const site = new HostClient(t.app, MARKETING);
      const r = await site.get('/api/v1/public/plans');
      const mine = r.body.find((p: { code: string }) => p.code === PLAN);
      expect(mine.prices[0]).toMatchObject({ amount: '1500.00', currency: 'EGP', interval: 'MONTHLY' });
      expect(r.body.find((p: { code: string }) => p.code === `${PLAN}_S`)).toBeUndefined();
      expect((await new HostClient(t.app, 'console.lab.test').get('/api/v1/public/plans')).status).toBe(404);
    });
  });

  describe('registration and approval', () => {
    const slug = `lab${Date.now() % 1_000_000}`;

    it('validates the slug and password', async () => {
      const site = new HostClient(t.app, MARKETING);
      expect((await site.post('/api/v1/public/registrations', registration('console', PLAN))).body.error.code).toBe('VALIDATION_ERROR');
      expect((await site.post('/api/v1/public/registrations', registration('Bad Slug', PLAN))).status).toBe(400);
      const weak = registration(`${slug}w`, PLAN);
      weak.owner.password = 'short';
      expect((await site.post('/api/v1/public/registrations', weak)).body.error.code).toBe('WEAK_PASSWORD');
      expect((await site.post('/api/v1/public/registrations', { ...registration(`${slug}x`, PLAN), acceptTerms: false })).status).toBe(400);
    });

    it('registers a lab as pending; its host does not exist yet', async () => {
      const site = new HostClient(t.app, MARKETING);
      const body = registration(slug, PLAN);
      const r = await site.post('/api/v1/public/registrations', { ...body, emailVerification: await emailCode(t, site, body.owner.email) });
      expect(r.status).toBe(201);
      expect((await site.post('/api/v1/public/registrations', registration(slug, PLAN))).body.error.code).toBe('SLUG_TAKEN');
      expect((await site.get(`/api/v1/public/registrations/slug-availability?slug=${slug}`)).body.available).toBe(false);

      const tenant = await tenantBySlug(slug);
      expect(tenant.status).toBe('PENDING_APPROVAL');
      const lab = new HostClient(t.app, `${slug}.lab.test`);
      expect((await lab.post('/api/v1/auth/staff/login', { identifier: `owner@${slug}.test`, password: 'owner password 123' })).status).toBe(404);
    });

    it('approval opens the lab on its subdomain with a trial of the requested plan', async () => {
      const tenant = await tenantBySlug(slug);
      const list = await admin.get('/api/v1/platform/tenants?status=PENDING_APPROVAL');
      expect(list.body.items.some((x: { id: string }) => x.id === tenant.id)).toBe(true);

      expect((await admin.post(`/api/v1/platform/tenants/${tenant.id}/approve`, {})).status).toBe(204);
      expect((await admin.post(`/api/v1/platform/tenants/${tenant.id}/approve`, {})).body.error.code).toBe('TENANT_NOT_PENDING');

      // the owner must turn on two-step verification at the first sign-in
      const first = await new HostClient(t.app, `${slug}.lab.test`).post('/api/v1/auth/staff/login', { identifier: `owner@${slug}.test`, password: 'owner password 123' });
      expect(first.body.status).toBe('mfa_enrollment_required');
      const { c: lab } = await staffSignIn(t, `${slug}.lab.test`, `owner@${slug}.test`, 'owner password 123');
      const sub = await lab.get('/api/v1/subscription');
      expect(sub.body.tenantStatus).toBe('TRIAL');
      expect(sub.body.subscription.status).toBe('TRIALING');
      expect(sub.body.subscription.plan.code).toBe(PLAN);
      expect(sub.body.entitlements['limit.branches']).toEqual({ enabled: true, limit: '3' });
      expect(sub.body.entitlements['module.inventory']).toEqual({ enabled: false, limit: null });

      const audit = await t.platformDb.platformAuditLog.findFirst({ where: { action: 'tenant.approve', targetTenantId: tenant.id } });
      expect(audit).not.toBeNull();
    });

    it('enforces plan limits and per-tenant overrides', async () => {
      const tenant = await tenantBySlug(slug);
      const ent = t.app.get(EntitlementService);
      await expect(ent.assertWithinLimit(tenant.id, 'limit.branches', 2)).resolves.toBeUndefined();
      await expect(ent.assertWithinLimit(tenant.id, 'limit.branches', 3)).rejects.toMatchObject({ code: 'PLAN_LIMIT_REACHED', details: { limit: '3' } });
      await expect(ent.assertWithinLimit(tenant.id, 'limit.orders_monthly', 0)).rejects.toMatchObject({ code: 'PLAN_LIMIT_REACHED' });

      const o = await admin.put(`/api/v1/platform/tenants/${tenant.id}/overrides/limit.branches`, { enabled: true, limitValue: '5', reason: 'pilot agreement', expiresAt: null });
      expect(o.body.features['limit.branches']).toEqual({ enabled: true, limit: '5' });
      await expect(ent.assertWithinLimit(tenant.id, 'limit.branches', 3)).resolves.toBeUndefined();
    });

    it('refuses a plan change the lab has outgrown', async () => {
      const tenant = await tenantBySlug(slug);
      await seedBranch(t.platformDb, tenant.id, 'B1');
      await seedBranch(t.platformDb, tenant.id, 'B2');
      const r = await admin.put(`/api/v1/platform/tenants/${tenant.id}/subscription`, { action: 'change_plan', planId: smallPlanId });
      expect(r.body.error.code).toBe('USAGE_EXCEEDS_PLAN');
      expect(r.body.error.details[0]).toMatchObject({ feature: 'limit.branches', limit: '1', usage: 2 });
    });
  });

  describe('trial expiry, invoicing, payment and non-payment', () => {
    const slug = `pay${Date.now() % 1_000_000}`;
    let tenantId: string;
    let lab: HostClient;

    beforeAll(async () => {
      const site = new HostClient(t.app, MARKETING);
      const body = registration(slug, PLAN);
      await site.post('/api/v1/public/registrations', { ...body, emailVerification: await emailCode(t, site, body.owner.email) });
      tenantId = (await tenantBySlug(slug)).id;
      await admin.post(`/api/v1/platform/tenants/${tenantId}/approve`, {});
      await admin.put('/api/v1/platform/settings/billing', { pastDueDays: 3, graceDays: 7, invoiceLeadDays: 7, invoiceDueDays: 7, taxRatePercent: '14' });
      lab = (await staffSignIn(t, `${slug}.lab.test`, `owner@${slug}.test`, 'owner password 123')).c;
    });

    it('suspends the lab when the trial ends unpaid, but staff can still see why', async () => {
      const counts = await subs.runLifecycle(new Date(Date.now() + 15 * DAY));
      expect(counts.trialsExpired).toBeGreaterThanOrEqual(1);
      expect((await tenantBySlug(slug)).status).toBe('SUSPENDED');
      expect((await lab.get('/api/v1/public/tenant')).status).toBe(423);
      const sub = await lab.get('/api/v1/subscription');
      expect(sub.status).toBe(200);
      expect(sub.body.subscription.status).toBe('EXPIRED');
    });

    it('issues an invoice with tax in exact decimals', async () => {
      const inv = await admin.post(`/api/v1/platform/tenants/${tenantId}/invoices`, {});
      expect(inv.status).toBe(201);
      expect(inv.body.number).toMatch(/^LF-\d{4}-\d{6}$/);
      const again = await admin.post(`/api/v1/platform/tenants/${tenantId}/invoices`, {});
      expect(again.body.error.code).toBe('INVOICE_ALREADY_OPEN');
      const overview = await admin.get('/api/v1/platform/overview');
      expect(overview.body.openInvoices).toBeGreaterThanOrEqual(1);
      expect(overview.body.tenants.SUSPENDED).toBeGreaterThanOrEqual(1);
      expect(overview.body.outstanding).toContainEqual({ currency: 'EGP', amount: expect.stringMatching(/^\d+\.\d{2}$/) });
      const list = await admin.get(`/api/v1/platform/tenants/${tenantId}/invoices`);
      expect(list.body[0]).toMatchObject({ subtotal: '1500.00', taxTotal: '210.00', total: '1710.00', amountPaid: '0.00', status: 'OPEN' });
    });

    it('accepts partial payments, refuses overpayment and duplicate references, and reactivates on full payment', async () => {
      const [inv] = (await admin.get(`/api/v1/platform/tenants/${tenantId}/invoices`)).body;
      const pay = (amount: string, reference: string) => admin.post(`/api/v1/platform/invoices/${inv.id}/payments`, { amount, reference });

      expect((await pay('1000.00', 'TRX-1')).status).toBe(204);
      expect((await tenantBySlug(slug)).status).toBe('SUSPENDED');
      expect((await pay('710.01', 'TRX-2')).body.error).toMatchObject({ code: 'OVERPAYMENT', details: { remaining: '710.00' } });
      expect((await pay('10', 'TRX-1')).status).toBe(409);
      expect((await pay('710', 'TRX-3')).status).toBe(204);

      const [paid] = (await admin.get(`/api/v1/platform/tenants/${tenantId}/invoices`)).body;
      expect(paid).toMatchObject({ status: 'PAID', amountPaid: '1710.00' });
      expect((await tenantBySlug(slug)).status).toBe('ACTIVE');
      expect((await lab.get('/api/v1/public/tenant')).status).toBe(200);
      const sub = await subs.current(tenantId);
      expect(sub?.status).toBe('ACTIVE');
      expect(sub!.currentPeriodEnd.getTime() - Date.now()).toBeGreaterThan(27 * DAY);
    });

    it('issues the renewal invoice ahead of period end, then walks past due → grace → suspended', async () => {
      const sub = (await subs.current(tenantId))!;
      const end = sub.currentPeriodEnd.getTime();

      await subs.runLifecycle(new Date(end - 5 * DAY));
      const invoices = await t.platformDb.subscriptionInvoice.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
      expect(invoices).toHaveLength(2);
      expect(invoices[1]!.periodStart!.getTime()).toBe(end);
      await subs.runLifecycle(new Date(end - 4 * DAY)); // idempotent: no second renewal invoice
      expect(await t.platformDb.subscriptionInvoice.count({ where: { tenantId } })).toBe(2);

      await subs.runLifecycle(new Date(end + 1 * DAY));
      expect((await subs.current(tenantId))!.status).toBe('PAST_DUE');
      expect((await tenantBySlug(slug)).status).toBe('PAST_DUE');
      expect((await lab.get('/api/v1/public/tenant')).status).toBe(200); // still fully usable

      await subs.runLifecycle(new Date(end + 4 * DAY));
      const grace = (await subs.current(tenantId))!;
      expect(grace.status).toBe('GRACE');

      await subs.runLifecycle(new Date(grace.graceEndsAt!.getTime() + 1000));
      expect((await subs.current(tenantId))!.status).toBe('SUSPENDED');
      const tenant = await tenantBySlug(slug);
      expect(tenant).toMatchObject({ status: 'SUSPENDED', suspensionReason: 'auto:non_payment' });
    });

    it('does not lift a manual suspension when an invoice is paid', async () => {
      // reactivate through payment of the renewal invoice first
      const open = await t.platformDb.subscriptionInvoice.findFirstOrThrow({ where: { tenantId, status: 'OPEN' } });
      await admin.post(`/api/v1/platform/invoices/${open.id}/payments`, { amount: open.total.toString(), reference: 'TRX-RENEW' });
      expect((await tenantBySlug(slug)).status).toBe('ACTIVE');

      expect((await admin.post(`/api/v1/platform/tenants/${tenantId}/suspend`, { reason: 'abuse report under review' })).status).toBe(204);
      const inv = await admin.post(`/api/v1/platform/tenants/${tenantId}/invoices`, {});
      const row = await t.platformDb.subscriptionInvoice.findUniqueOrThrow({ where: { id: inv.body.id } });
      await admin.post(`/api/v1/platform/invoices/${row.id}/payments`, { amount: row.total.toString(), reference: 'TRX-AFTER-MANUAL' });
      expect((await tenantBySlug(slug)).status).toBe('SUSPENDED');

      expect((await admin.post(`/api/v1/platform/tenants/${tenantId}/reactivate`, {})).status).toBe(204);
      expect((await tenantBySlug(slug)).status).toBe('ACTIVE');
    });
  });
});
