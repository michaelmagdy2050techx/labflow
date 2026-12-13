import { createHmac, hkdfSync, randomInt, timingSafeEqual } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Logger, Param, ParseUUIDPipe, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Public } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { IdempotencyService } from '../common/idempotency.service.js';
import { publicHost } from '../common/public-host.js';
import { ReportPdfService } from '../documents/report-pdf.service.js';
import { sendDocument } from '../documents/send.js';
import { money } from '../common/money.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import type { Env } from '../config/env.js';
import { InjectEnv } from '../config/config.module.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { EntitlementService, RequireFeature } from '../entitlements/entitlements.service.js';
import { nextSequence } from '../common/sequence.js';
import { labClock } from '../finance/numbering.js';
import type { Prisma } from '../generated/prisma/client.js';
import { day } from '../inventory/stock.js';
import { loadReport, patientCopy } from '../lims/report-data.js';
import { Mailer } from '../messaging/mailer.js';
import { Address, aptSelect, Phone, cancelAppointment, createBooking, moveAppointment, type Actor } from '../booking/appointments.controller.js';
import { HHMM, labWall } from '../booking/clock.js';
import { onlineSettings } from '../booking/online-settings.js';
import { patientTrack } from '../booking/tracking.js';
import { TenantRoute } from '../tenancy/surface.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import { CurrentPatient, PatientGuard, PatientSessions, type PatientPrincipal } from './patient-session.js';
import { linkedIds, MAX_PEOPLE, profile, Relation, requestKnownRecords } from './people.js';
import { Items, placeOf, quoteFor } from './place.js';
import { assertBookableDate, LEAD_MINUTES } from './public-booking.controller.js';

const CODE_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;

const Email = z.email('اكتب إيميل صحيح').max(200).transform((v) => v.trim().toLowerCase());
const CodeBody = z.object({ email: Email }).strict();
const VerifyBody = z.object({ email: Email, verificationId: z.uuid(), code: z.string().trim().max(10) }).strict();
const PersonBody = z
  .object({
    fullNameAr: z.string().trim().min(3, 'اكتب الاسم بالكامل').max(120),
    relation: Relation,
    sex: z.enum(['MALE', 'FEMALE']),
    birthDate: day,
    phone: Phone.optional(),
  })
  .strict();
const BookBody = z
  .object({
    patientId: z.uuid(),
    type: z.enum(['BRANCH_VISIT', 'HOME_COLLECTION']),
    branchId: z.uuid().optional(),
    zoneId: z.uuid().optional(),
    date: day,
    time: HHMM,
    items: Items,
    notes: z.string().trim().max(500).optional().transform((v) => v || null),
    address: Address.optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.type === 'BRANCH_VISIT' && (!b.branchId || b.zoneId)) ctx.addIssue({ code: 'custom', path: ['branchId'], message: 'اختار الفرع' });
    if (b.type === 'HOME_COLLECTION' && (!b.zoneId || b.branchId)) ctx.addIssue({ code: 'custom', path: ['zoneId'], message: 'اختار المنطقة' });
    if (b.type === 'HOME_COLLECTION' && !b.address) ctx.addIssue({ code: 'custom', path: ['address'], message: 'اكتب عنوان الزيارة' });
  });
const MoveBody = z.object({ date: day, time: HHMM }).strict();
const CancelBody = z.object({ reason: z.string().trim().max(300).optional() }).strict();

const codeInvalid = (): AppError => AppError.badRequest('OTP_INVALID', 'الكود غلط أو انتهى. اطلب كود جديد.');
const notFound = (): AppError => AppError.notFound('APPOINTMENT_NOT_FOUND', 'الحجز مش موجود.');

const bookingSelect = {
  id: true, appointmentNo: true, type: true, source: true, status: true, scheduledStart: true, scheduledEnd: true, notes: true, cancelReason: true,
  requestedItems: true, quotedTotal: true, createdAt: true, branchId: true,
  patient: { select: { id: true, fullNameAr: true } },
  branch: { select: { nameAr: true, addressAr: true, phone: true } },
  homeVisit: { select: { visitNo: true, status: true, addressText: true, travelFee: true, zone: { select: { id: true, nameAr: true } } } },
} satisfies Prisma.AppointmentSelect;
type BookingRow = Prisma.AppointmentGetPayload<{ select: typeof bookingSelect }>;

/**
 * The patient portal on the lab's host. Sign-in is a 6-digit code sent to the patient's email (no SMS
 * provider is connected). A signed-in account sees and books for the people linked to it: records the lab
 * holds under the same email once staff approve them, and people the account adds itself. It never sees anyone else.
 */
@Public()
@ApiTags('patient-portal')
@TenantRoute()
@RequireFeature('module.online_booking')
@Controller('v1/portal')
export class PortalController {
  private readonly logger = new Logger(PortalController.name);
  private readonly key: Buffer;

  constructor(
    private readonly db: TenantDb,
    private readonly sessions: PatientSessions,
    private readonly mailer: Mailer,
    private readonly rateLimit: RateLimitService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly idem: IdempotencyService,
    private readonly pdfs: ReportPdfService,
    @InjectEnv() env: Env,
  ) {
    this.key = Buffer.from(hkdfSync('sha256', Buffer.from(env.MASTER_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'labflow:portal-otp', 32));
  }

  /** Sends a sign-in code. Answers the same whether or not the email is known, so it reveals nothing. */
  @Post('auth/code')
  @HttpCode(200)
  async code(@Body(new ZodPipe(CodeBody)) b: z.output<typeof CodeBody>, @Meta() meta: RequestMeta) {
    const tenantId = RequestContextStore.tenant().id;
    await this.rateLimit.consume(`portal-code:${tenantId}:${b.email}`, 3, 600);
    if (meta.ip) await this.rateLimit.consume(`portal-code-ip:${meta.ip}`, 10, 3600);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const { id, lab } = await this.db.tx(tenantId, async (db) => {
      // a new code cancels the earlier ones
      await db.otpChallenge.updateMany({ where: { target: b.email, purpose: 'LOGIN', consumedAt: null }, data: { consumedAt: new Date() } });
      const c = await db.otpChallenge.create({
        data: { tenantId, target: b.email, purpose: 'LOGIN', channel: 'EMAIL', codeHash: this.hash(code), expiresAt: new Date(Date.now() + CODE_TTL_MS), ip: meta.ip },
        select: { id: true },
      });
      return { id: c.id, lab: await db.tenant.findFirstOrThrow({ select: { nameAr: true } }) };
    });
    try {
      await this.mailer.send({
        to: b.email,
        subject: `كود الدخول لحسابك في ${lab.nameAr}`,
        text: `كود الدخول لحسابك في ${lab.nameAr}:\n\n${code}\n\nالكود صالح 10 دقايق ولمرة واحدة. متقولوش لحد، المعمل عمره ما هيطلبه منك. لو انت مطلبتش الكود ده تجاهل الرسالة.\n\n${lab.nameAr}`,
      });
    } catch (e) {
      this.logger.error(`portal code email failed: ${e instanceof Error ? e.message : String(e)}`);
      await this.db.tx(tenantId, (db) => db.otpChallenge.updateMany({ where: { id }, data: { consumedAt: new Date() } }));
      throw new AppError(503, 'EMAIL_NOT_SENT', 'مقدرناش نبعت الإيميل دلوقتي. جرب كمان شوية.');
    }
    return { verificationId: id, expiresInSeconds: CODE_TTL_MS / 1000 };
  }

  @Post('auth/verify')
  @HttpCode(200)
  async verify(@Body(new ZodPipe(VerifyBody)) b: z.output<typeof VerifyBody>, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const tenantId = RequestContextStore.tenant().id;
    // on top of 5 tries per code: a cap per email and per address, so guessing across many codes stays hopeless
    await this.rateLimit.consume(`portal-verify:${tenantId}:${b.email}`, 15, 3600);
    if (meta.ip) await this.rateLimit.consume(`portal-verify-ip:${meta.ip}`, 30, 3600);
    const c = await this.db.read(tenantId, (db) => db.otpChallenge.findFirst({ where: { id: b.verificationId, purpose: 'LOGIN', target: b.email } }));
    if (!c || c.consumedAt || c.expiresAt <= new Date()) throw codeInvalid();
    // the attempt is spent in its own commit before checking, so a wrong code still uses one up
    const counted = await this.db.tx(tenantId, (db) =>
      db.otpChallenge.updateMany({ where: { id: c.id, consumedAt: null, attempts: { lt: MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } }),
    );
    if (counted.count === 0) throw AppError.badRequest('OTP_TOO_MANY_ATTEMPTS', 'محاولات كتير غلط. اطلب كود جديد.');
    const given = Buffer.from(this.hash(b.code));
    const stored = Buffer.from(c.codeHash);
    if (!/^\d{6}$/.test(b.code) || given.length !== stored.length || !timingSafeEqual(given, stored)) throw codeInvalid();

    const accountId = await this.db.tx(tenantId, async (db) => {
      const used = await db.otpChallenge.updateMany({ where: { id: c.id, consumedAt: null }, data: { consumedAt: new Date() } });
      if (!used.count) throw codeInvalid();
      await db.patientAccount.createMany({ data: [{ tenantId, email: b.email }], skipDuplicates: true });
      const account = await db.patientAccount.findFirstOrThrow({ where: { email: b.email }, select: { id: true, anonymizedAt: true } });
      if (account.anonymizedAt) throw codeInvalid();
      await db.patientAccount.update({ where: { id: account.id }, data: { lastLoginAt: new Date() } });
      const requested = await requestKnownRecords(db, tenantId, account.id, b.email);
      await this.audit.record(tenantId, { actorType: 'PATIENT', actorId: account.id, action: 'portal.sign_in', entityType: 'PatientAccount', entityId: account.id, metadata: { requested }, meta }, db);
      return account.id;
    });
    const s = await this.sessions.create(tenantId, accountId, meta);
    this.sessions.setCookie(res, s.token, s.expiresAt);
    return this.db.read(tenantId, (db) => profile(db, accountId, b.email));
  }

  @Post('auth/logout')
  @HttpCode(200)
  @UseGuards(PatientGuard)
  async logout(@CurrentPatient() p: PatientPrincipal, @Res({ passthrough: true }) res: Response) {
    await this.sessions.revoke(p.tenantId, p.sessionId);
    this.sessions.clearCookie(res);
    return { ok: true };
  }

  @Get('me')
  @UseGuards(PatientGuard)
  me(@CurrentPatient() p: PatientPrincipal) {
    return this.db.read(p.tenantId, (db) => profile(db, p.accountId, p.email));
  }

  /** Adds a person the account books for (themself or family). Creates a new patient record: it never claims an existing one. */
  @Post('people')
  @UseGuards(PatientGuard)
  async addPerson(@CurrentPatient() p: PatientPrincipal, @Body(new ZodPipe(PersonBody)) b: z.output<typeof PersonBody>, @Meta() meta: RequestMeta) {
    await this.rateLimit.consume(`portal-people:${p.accountId}`, 10, 86_400);
    return this.db.tx(p.tenantId, async (db) => {
      await db.$executeRaw`SELECT 1 FROM "PatientAccount" WHERE "id" = ${p.accountId}::uuid FOR UPDATE`;
      const links = await db.familyLink.findMany({ where: { accountId: p.accountId, isActive: true }, select: { relation: true } });
      if (links.length >= MAX_PEOPLE) throw AppError.conflict('TOO_MANY_PEOPLE', `الحساب فيه ${MAX_PEOPLE} أشخاص، ده الحد.`);
      if (b.relation === 'SELF' && links.some((l) => l.relation === 'SELF')) throw AppError.conflict('SELF_EXISTS', 'انت متسجل في الحساب بالفعل.');
      if (b.birthDate > labWall(new Date(), (await labClock(db)).timeZone).date) throw AppError.badRequest('BIRTHDATE_INVALID', 'تاريخ الميلاد مش صحيح.');
      const n = await nextSequence(db, p.tenantId, 'PATIENT');
      const patient = await db.patient.create({
        data: {
          tenantId: p.tenantId, patientNo: `P-${n.toString().padStart(6, '0')}`, fullNameAr: b.fullNameAr, sex: b.sex, birthDate: new Date(`${b.birthDate}T00:00:00Z`),
          phone: b.phone || null, email: b.relation === 'SELF' ? p.email : null,
        },
        select: { id: true },
      });
      await db.familyLink.createMany({ data: [{ tenantId: p.tenantId, accountId: p.accountId, patientId: patient.id, relation: b.relation }] });
      await this.audit.record(p.tenantId, { actorType: 'PATIENT', actorId: p.accountId, action: 'portal.person_add', entityType: 'Patient', entityId: patient.id, metadata: { relation: b.relation }, meta }, db);
      return profile(db, p.accountId, p.email);
    });
  }

  @Get('bookings')
  @UseGuards(PatientGuard)
  bookings(@CurrentPatient() p: PatientPrincipal) {
    return this.db.read(p.tenantId, async (db) => {
      const [{ timeZone }, settings, ids] = await Promise.all([labClock(db), onlineSettings(db), linkedIds(db, p.accountId)]);
      const rows = await db.appointment.findMany({
        where: { OR: [{ accountId: p.accountId }, { patientId: { in: ids } }] },
        orderBy: { scheduledStart: 'desc' },
        take: 100,
        select: bookingSelect,
      });
      return { policy: { changeNoticeHours: settings.changeNoticeHours }, items: rows.map((r) => bookingOut(r, timeZone, settings.changeNoticeHours)) };
    });
  }

  /** Books online for a person linked to the account. Prices and the slot are checked again on the server. */
  @Post('bookings')
  @UseGuards(PatientGuard)
  async book(@CurrentPatient() p: PatientPrincipal, @Body(new ZodPipe(BookBody)) b: z.output<typeof BookBody>, @Headers('idempotency-key') key: string | undefined, @Meta() meta: RequestMeta) {
    return this.idem.run(`${p.tenantId}:portal:${p.accountId}:booking`, key, b, async () => {
      await this.rateLimit.consume(`portal-book:${p.accountId}`, 10, 86_400);
      return this.db.tx(p.tenantId, async (db) => {
        const [{ timeZone }, settings] = await Promise.all([labClock(db), onlineSettings(db)]);
        // one booking at a time per account, so the open-bookings limit cannot be raced
        await db.$executeRaw`SELECT 1 FROM "PatientAccount" WHERE "id" = ${p.accountId}::uuid FOR UPDATE`;
        if (!(await linkedIds(db, p.accountId)).includes(b.patientId)) throw AppError.badRequest('PATIENT_INVALID', 'الشخص ده مش في حسابك.');
        const open = await db.appointment.count({ where: { accountId: p.accountId, status: { in: ['REQUESTED', 'CONFIRMED'] }, scheduledStart: { gt: new Date() } } });
        if (open >= settings.maxOpenPerAccount) throw AppError.conflict('TOO_MANY_BOOKINGS', `عندك ${open} حجوزات مفتوحة. ده أقصى عدد يسمح بيه المعمل.`);
        assertBookableDate(b.date, labWall(new Date(), timeZone).date, settings.maxDaysAhead);
        const place = await placeOf(db, p.tenantId, b, this.entitlements);
        const quote = await quoteFor(db, place, b.items);
        const actor: Actor = { tenantId: p.tenantId, userId: p.accountId, actorType: 'PATIENT' };
        const apt = await createBooking(db, actor, place.resource, {
          patientId: b.patientId, type: b.type, date: b.date, time: b.time, source: 'ONLINE', status: settings.autoConfirm ? 'CONFIRMED' : 'REQUESTED',
          notes: b.notes, address: b.address ?? null, accountId: p.accountId,
          requestedItems: quote.lines.map((l) => (l.testId ? { testId: l.testId, nameAr: l.nameAr, price: l.price } : { packageId: l.packageId, nameAr: l.nameAr, price: l.price })),
          quotedTotal: quote.total,
        }, timeZone);
        if (apt.scheduledStart.getTime() < Date.now() + LEAD_MINUTES * 60_000) throw AppError.badRequest('SLOT_PAST', 'الميعاد ده قرب أوي. اختار ميعاد بعده.');
        await this.audit.record(p.tenantId, { actorType: 'PATIENT', actorId: p.accountId, action: 'appointment.create', entityType: 'Appointment', entityId: apt.id, metadata: { appointmentNo: apt.appointmentNo, type: b.type, date: b.date, time: b.time, source: 'ONLINE' }, meta }, db);
        const row = await db.appointment.findUniqueOrThrow({ where: { id: apt.id }, select: bookingSelect });
        return bookingOut(row, timeZone, settings.changeNoticeHours);
      });
    });
  }

  /** How a home visit is going: the steps, the collector's first name and, while on the way, roughly how far. */
  @Get('bookings/:id/track')
  @UseGuards(PatientGuard)
  @RequireFeature('module.home_collection')
  track(@CurrentPatient() p: PatientPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      const ids = await linkedIds(db, p.accountId);
      const apt = await db.appointment.findFirst({
        where: { id, type: 'HOME_COLLECTION', OR: [{ accountId: p.accountId }, { patientId: { in: ids } }] },
        select: { homeVisit: { select: { id: true } } },
      });
      if (!apt?.homeVisit) throw notFound();
      const { timeZone } = await labClock(db);
      return patientTrack(db, apt.homeVisit.id, timeZone);
    });
  }

  @Post('bookings/:id/reschedule')
  @HttpCode(200)
  @UseGuards(PatientGuard)
  reschedule(@CurrentPatient() p: PatientPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(MoveBody)) b: z.output<typeof MoveBody>, @Meta() meta: RequestMeta) {
    return this.change(p, id, meta, 'appointment.reschedule', async (db, apt, timeZone, maxDaysAhead) => {
      assertBookableDate(b.date, labWall(new Date(), timeZone).date, maxDaysAhead);
      const slot = await moveAppointment(db, { tenantId: p.tenantId, userId: p.accountId, actorType: 'PATIENT' }, apt, b.date, b.time, timeZone);
      if (slot.start.getTime() < Date.now() + LEAD_MINUTES * 60_000) throw AppError.badRequest('SLOT_PAST', 'الميعاد ده قرب أوي. اختار ميعاد بعده.');
      // a moved online booking needs the lab to look at it again unless the lab confirms automatically
      return { to: b };
    });
  }

  @Post('bookings/:id/cancel')
  @HttpCode(200)
  @UseGuards(PatientGuard)
  cancel(@CurrentPatient() p: PatientPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CancelBody)) b: z.output<typeof CancelBody>, @Meta() meta: RequestMeta) {
    return this.change(p, id, meta, 'appointment.cancel', async (db, apt, timeZone) => {
      const reason = b.reason ? `ألغاه المريض: ${b.reason}` : 'ألغاه المريض من الموقع';
      await cancelAppointment(db, { tenantId: p.tenantId, userId: p.accountId, actorType: 'PATIENT' }, apt, reason, timeZone);
      return { reason };
    });
  }

  /** Reports the lab released for the people linked to the account, newest first. */
  @Get('results')
  @UseGuards(PatientGuard)
  results(@CurrentPatient() p: PatientPrincipal) {
    return this.db.read(p.tenantId, async (db) => {
      const ids = await linkedIds(db, p.accountId);
      const orders = await db.order.findMany({
        where: { patientId: { in: ids }, reports: { some: { status: { not: 'REVOKED' }, releasedAt: { not: null } } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: { id: true, orderNo: true, createdAt: true, status: true, patient: { select: { id: true, fullNameAr: true } }, branch: { select: { nameAr: true } } },
      });
      return { items: orders.map(({ status, ...o }) => ({ ...o, complete: status === 'RELEASED' })) };
    });
  }

  @Get('results/:orderId')
  @UseGuards(PatientGuard)
  report(@CurrentPatient() p: PatientPrincipal, @Param('orderId', ParseUUIDPipe) orderId: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const ids = await linkedIds(db, p.accountId);
      const order = await db.order.findUnique({ where: { id: orderId }, select: { patientId: true } });
      const r = order && ids.includes(order.patientId) ? await loadReport(db, orderId) : null;
      if (!r?.report.releasedAt) throw AppError.notFound('REPORT_NOT_FOUND', 'النتيجة مش موجودة.');
      await db.report.updateMany({ where: { id: r.report.id, firstViewedAt: null }, data: { firstViewedAt: new Date() } });
      await this.audit.record(p.tenantId, { actorType: 'PATIENT', actorId: p.accountId, action: 'report.view', entityType: 'Report', entityId: r.report.id, metadata: { via: 'portal' }, meta }, db);
      return patientCopy(r);
    });
  }

  /** The same report as PDF. */
  @Get('results/:orderId/pdf')
  @UseGuards(PatientGuard)
  async reportPdf(@CurrentPatient() p: PatientPrincipal, @Param('orderId', ParseUUIDPipe) orderId: string, @Req() req: Request, @Res() res: Response, @Meta() meta: RequestMeta) {
    const pdf = await this.pdfs.download(
      p.tenantId,
      publicHost(req),
      { type: 'PATIENT', id: null },
      async (db) => {
        const ids = await linkedIds(db, p.accountId);
        const order = await db.order.findUnique({ where: { id: orderId }, select: { patientId: true } });
        const r = order && ids.includes(order.patientId) ? await loadReport(db, orderId) : null;
        if (!r?.report.releasedAt) throw AppError.notFound('REPORT_NOT_FOUND', 'النتيجة مش موجودة.');
        return r;
      },
      (db, r) => this.audit.record(p.tenantId, { actorType: 'PATIENT', actorId: p.accountId, action: 'report.download', entityType: 'Report', entityId: r.report.id, metadata: { version: r.report.version, via: 'portal' }, meta }, db),
    );
    sendDocument(res, pdf.bytes, 'application/pdf', pdf.fileName);
  }

  private change(
    p: PatientPrincipal,
    id: string,
    meta: RequestMeta,
    action: string,
    fn: (db: TenantClient, apt: Prisma.AppointmentGetPayload<{ select: typeof aptSelect }>, timeZone: string, maxDaysAhead: number) => Promise<Record<string, unknown>>,
  ) {
    return this.db.tx(p.tenantId, async (db) => {
      const [{ timeZone }, settings] = await Promise.all([labClock(db), onlineSettings(db)]);
      await db.$executeRaw`SELECT 1 FROM "Appointment" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const apt = await db.appointment.findUnique({ where: { id }, select: aptSelect });
      if (!apt || !(apt.accountId === p.accountId || (await linkedIds(db, p.accountId)).includes(apt.patient.id))) throw notFound();
      if (apt.status !== 'REQUESTED' && apt.status !== 'CONFIRMED') throw AppError.conflict('APPOINTMENT_NOT_OPEN', 'الحجز ده مش مفتوح للتغيير.');
      if (!changeable(apt.scheduledStart, settings.changeNoticeHours)) {
        throw AppError.conflict('TOO_LATE_TO_CHANGE', `التغيير أو الإلغاء من الموقع متاح لحد ${settings.changeNoticeHours} ساعة قبل الميعاد. كلم المعمل.`);
      }
      const metadata = await fn(db, apt, timeZone, settings.maxDaysAhead);
      await this.audit.record(p.tenantId, { actorType: 'PATIENT', actorId: p.accountId, action, entityType: 'Appointment', entityId: id, metadata: { appointmentNo: apt.appointmentNo, ...metadata }, meta }, db);
      return bookingOut(await db.appointment.findUniqueOrThrow({ where: { id }, select: bookingSelect }), timeZone, settings.changeNoticeHours);
    });
  }

  private hash(code: string): string {
    return createHmac('sha256', this.key).update(code).digest('base64url');
  }
}

const changeable = (start: Date, noticeHours: number) => start.getTime() - Date.now() >= noticeHours * 3_600_000;

function bookingOut({ scheduledStart, scheduledEnd, quotedTotal, homeVisit, requestedItems, ...r }: BookingRow, timeZone: string, noticeHours: number) {
  const open = r.status === 'REQUESTED' || r.status === 'CONFIRMED';
  return {
    ...r,
    ...labWall(scheduledStart, timeZone),
    endTime: labWall(scheduledEnd, timeZone).time,
    items: Array.isArray(requestedItems) ? requestedItems : [],
    quotedTotal: quotedTotal ? money(quotedTotal.toString()) : null,
    homeVisit: homeVisit && { ...homeVisit, travelFee: money(homeVisit.travelFee.toString()) },
    canChange: open && changeable(scheduledStart, noticeHours) && (!homeVisit || ['REQUESTED', 'ASSIGNED', 'ACCEPTED'].includes(homeVisit.status)),
  };
}
