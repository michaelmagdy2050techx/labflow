import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Public } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { normalizePhone } from '../common/phone.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { hashPassword, passwordProblem } from '../crypto/passwords.js';
import { PlatformDb } from '../database/platform-db.service.js';
import { serializePlan } from '../platform/plans.controller.js';
import { EmailOtpService } from '../messaging/email-otp.service.js';
import { MarketingRoute } from '../tenancy/surface.js';

/** Labels a lab may not take: they collide with platform hosts or invite impersonation. */
const RESERVED = new Set([
  'www', 'console', 'admin', 'api', 'app', 'apps', 'mail', 'email', 'smtp', 'ftp', 'status', 'docs', 'help', 'support',
  'billing', 'blog', 'static', 'assets', 'cdn', 'edge', 'auth', 'login', 'register', 'signup', 'dashboard', 'labflow', 'test', 'demo',
]);
const Slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9-]{1,28}[a-z0-9]$/, 'الاسم المختصر من 3 لـ 30 حرف إنجليزي صغير وأرقام وشرطة، ويبدأ بحرف')
  .refine((s) => !s.includes('--'), 'مينفعش شرطتين ورا بعض')
  .refine((s) => !RESERVED.has(s), 'الاسم ده محجوز');

const Phone = z.string().transform((v, ctx) => {
  const p = normalizePhone(v);
  if (!p) ctx.addIssue({ code: 'custom', message: 'رقم الموبايل مش صحيح' });
  return p ?? '';
});

const RegistrationBody = z
  .object({
    lab: z
      .object({
        nameAr: z.string().trim().min(2).max(120),
        nameEn: z.string().trim().min(2).max(120),
        legalName: z.string().trim().min(2).max(200),
        slug: Slug,
        city: z.string().trim().min(2).max(80),
        contactEmail: z.email().max(200).transform((v) => v.toLowerCase()),
        contactPhone: Phone,
        commercialRegNo: z.string().trim().max(50).optional(),
        taxNumber: z.string().trim().max(50).optional(),
      })
      .strict(),
    owner: z
      .object({
        fullNameAr: z.string().trim().min(2).max(120),
        email: z.email().max(200).transform((v) => v.toLowerCase()),
        phone: Phone,
        password: z.string().min(1).max(200),
      })
      .strict(),
    planCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,30}$/),
    /** From POST registrations/email-verification, sent to owner.email. */
    emailVerification: z.object({ id: z.uuid(), code: z.string().trim().regex(/^\d{6}$/, 'الكود 6 أرقام') }).strict(),
    acceptTerms: z.literal(true, { message: 'لازم توافق على الشروط وسياسة الخصوصية واتفاقية معالجة البيانات' }),
  })
  .strict();

const VerificationBody = z.object({ email: z.email('اكتب إيميل صحيح').max(200).transform((v) => v.toLowerCase()) }).strict();

/** Product site: plans and new-lab registration. A registration waits for platform approval. */
@ApiTags('public')
@Public()
@MarketingRoute()
@Controller('v1/public')
export class RegistrationController {
  constructor(
    private readonly db: PlatformDb,
    private readonly rateLimit: RateLimitService,
    private readonly audit: AuditService,
    private readonly emailOtp: EmailOtpService,
  ) {}

  @Get('plans')
  async plans() {
    const plans = await this.db.subscriptionPlan.findMany({
      where: { isPublic: true, isActive: true },
      orderBy: { sortOrder: 'asc' },
      include: { prices: { where: { isActive: true } }, entitlements: true },
    });
    return plans.map(serializePlan);
  }

  @Get('registrations/slug-availability')
  async slugAvailability(@Query('slug') raw: string, @Meta() meta: RequestMeta) {
    await this.rateLimit.consume(`slug-check:${meta.ip}`, 60, 600);
    const parsed = Slug.safeParse(raw ?? '');
    if (!parsed.success) return { available: false, reason: parsed.error.issues[0]?.message };
    const taken = await this.db.tenant.count({ where: { slug: parsed.data } });
    return { available: taken === 0, slug: parsed.data };
  }

  /** Step 1: email the owner a 6-digit code. Says nothing about whether the email is already known. */
  @Post('registrations/email-verification')
  @HttpCode(201)
  sendCode(@Body(new ZodPipe(VerificationBody)) b: z.infer<typeof VerificationBody>, @Meta() meta: RequestMeta) {
    return this.emailOtp.send('REGISTRATION', b.email, meta.ip ?? null);
  }

  /** Step 2: the full application, accepted only with the code sent to owner.email. */
  @Post('registrations')
  @HttpCode(201)
  async register(@Body(new ZodPipe(RegistrationBody)) b: z.infer<typeof RegistrationBody>, @Meta() meta: RequestMeta) {
    await this.rateLimit.consume(`registration:${meta.ip}`, 5, 3600);
    const problem = passwordProblem(b.owner.password);
    if (problem) throw AppError.badRequest('WEAK_PASSWORD', problem);
    const plan = await this.db.subscriptionPlan.findFirst({ where: { code: b.planCode, isActive: true, isPublic: true } });
    if (!plan) throw AppError.badRequest('PLAN_NOT_AVAILABLE', 'الباقة دي مش متاحة.');
    if (await this.db.tenant.count({ where: { slug: b.lab.slug } })) throw AppError.conflict('SLUG_TAKEN', 'الاسم المختصر ده مستخدم.');
    // Last, so a code is not burnt by an application that fails for another reason.
    await this.emailOtp.consume(b.emailVerification.id, 'REGISTRATION', b.owner.email, b.emailVerification.code);
    const verifiedAt = new Date().toISOString();

    const passwordHash = await hashPassword(b.owner.password);
    const tenant = await this.db.$transaction(async (tx) => {
      const t = await tx.tenant.create({
        data: {
          slug: b.lab.slug,
          status: 'PENDING_APPROVAL',
          legalName: b.lab.legalName,
          nameAr: b.lab.nameAr,
          nameEn: b.lab.nameEn,
          contactEmail: b.lab.contactEmail,
          contactPhone: b.lab.contactPhone,
          commercialRegNo: b.lab.commercialRegNo,
          taxNumber: b.lab.taxNumber,
        },
      });
      await tx.user.create({
        data: { tenantId: t.id, email: b.owner.email, phone: b.owner.phone, passwordHash, fullNameAr: b.owner.fullNameAr, isOwner: true },
      });
      await tx.tenantSetting.createMany({
        data: [
          { tenantId: t.id, key: 'registration.requestedPlanCode', value: b.planCode },
          { tenantId: t.id, key: 'registration.city', value: b.lab.city },
          { tenantId: t.id, key: 'registration.termsAcceptedAt', value: verifiedAt },
          { tenantId: t.id, key: 'registration.ownerEmailVerifiedAt', value: verifiedAt },
          { tenantId: t.id, key: 'registration.ip', value: meta.ip ?? '' },
        ],
      });
      return t;
    });
    await this.audit.platform({ action: 'tenant.registered', targetTenantId: tenant.id, metadata: { slug: tenant.slug, plan: b.planCode }, meta });
    return { status: 'pending_approval' };
  }
}
