import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { money } from '../common/money.js';
import { normalizePhone } from '../common/phone.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { EntitlementService } from '../entitlements/entitlements.service.js';
import { labClock, nextNumber } from '../finance/numbering.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { ActorType } from '../generated/prisma/enums.js';
import { day } from '../inventory/stock.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { keyOf, release, reserve, type Resource, scheduleOf, slotAt } from './capacity.js';
import { addDays, HHMM, labInstant, labWall } from './clock.js';
import { liveState, stopSharing } from './tracking.js';
import { addEvent, unassign } from './visits.js';

export const VIEW = 'appointments.view';
export const CREATE = 'appointments.create';
export const MANAGE = 'appointments.manage';
export const DISPATCH = 'homevisits.dispatch';

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);
export const Phone = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const p = normalizePhone(v);
    if (!p) ctx.addIssue({ code: 'custom', message: 'رقم الموبايل مش صحيح' });
    return p ?? '';
  });
export const Coord = (min: number, max: number) => z.string().regex(/^-?\d{1,3}(\.\d{1,6})?$/).refine((v) => Number(v) >= min && Number(v) <= max, 'إحداثيات مش صحيحة');
export const Address = z
  .object({
    text: z.string().trim().min(5, 'اكتب العنوان بالتفصيل').max(300),
    notes: text(300),
    phone: Phone,
    latitude: Coord(-90, 90).nullable().optional().default(null),
    longitude: Coord(-180, 180).nullable().optional().default(null),
  })
  .strict();
const CreateBody = z
  .object({
    patientId: z.uuid(),
    type: z.enum(['BRANCH_VISIT', 'HOME_COLLECTION']),
    branchId: z.uuid().optional(),
    zoneId: z.uuid().optional(),
    date: day,
    time: HHMM,
    source: z.enum(['PHONE', 'WALK_IN']).default('PHONE'),
    notes: text(500),
    address: Address.optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.type === 'BRANCH_VISIT' && !b.branchId) ctx.addIssue({ code: 'custom', path: ['branchId'], message: 'اختار الفرع' });
    if (b.type === 'HOME_COLLECTION' && !b.zoneId) ctx.addIssue({ code: 'custom', path: ['zoneId'], message: 'اختار المنطقة' });
    if (b.type === 'HOME_COLLECTION' && !b.address) ctx.addIssue({ code: 'custom', path: ['address'], message: 'اكتب عنوان الزيارة' });
  });
const ListQuery = z.object({
  date: day.optional(),
  days: z.coerce.number().int().min(1).max(31).default(1),
  branchId: z.uuid().optional(),
  type: z.enum(['BRANCH_VISIT', 'HOME_COLLECTION', 'WALK_IN']).optional(),
  status: z.enum(['REQUESTED', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED', 'NO_SHOW']).optional(),
  patientId: z.uuid().optional(),
});
const AvailabilityQuery = z
  .object({ branchId: z.uuid().optional(), zoneId: z.uuid().optional(), date: day })
  .refine((q) => !!q.branchId !== !!q.zoneId, 'اختار فرع أو منطقة');
const MoveBody = z.object({ date: day, time: HHMM }).strict();
const ReasonBody = z.object({ reason: z.string().trim().min(3, 'اكتب السبب').max(300) }).strict();

const person = { select: { id: true, fullNameAr: true, phone: true } } as const;
export const aptSelect = {
  id: true, appointmentNo: true, type: true, source: true, status: true, scheduledStart: true, scheduledEnd: true, capacityKey: true, notes: true,
  cancelledAt: true, cancelReason: true, checkedInAt: true, createdAt: true, branchId: true, accountId: true, requestedItems: true, quotedTotal: true,
  patient: { select: { id: true, patientNo: true, fullNameAr: true, phone: true } },
  branch: { select: { id: true, nameAr: true } },
  order: { select: { id: true, orderNo: true, status: true } },
  homeVisit: {
    select: {
      id: true, visitNo: true, status: true, addressText: true, addressNotes: true, contactPhone: true, latitude: true, longitude: true, travelFee: true,
      failureReason: true, assignedAt: true, collectedAt: true, deliveredAt: true, trackLatitude: true, trackLongitude: true, trackedAt: true,
      zone: { select: { id: true, nameAr: true } },
      collector: { select: { id: true, user: person } },
    },
  },
} satisfies Prisma.AppointmentSelect;
export type AptRow = Prisma.AppointmentGetPayload<{ select: typeof aptSelect }>;

export const aptOut = ({ capacityKey: _k, homeVisit, quotedTotal, ...a }: AptRow, timeZone: string) => ({
  ...a,
  quotedTotal: quotedTotal ? money(quotedTotal.toString()) : null,
  ...labWall(a.scheduledStart, timeZone),
  endTime: labWall(a.scheduledEnd, timeZone).time,
  homeVisit: homeVisit && (({ trackLatitude: _la, trackLongitude: _lo, trackedAt: _at, ...hv }) => ({
    ...hv,
    latitude: hv.latitude?.toString() ?? null,
    longitude: hv.longitude?.toString() ?? null,
    travelFee: money(hv.travelFee.toString()),
    /** late, and where the collector's phone last was while on the way (staff only) */
    live: liveState(homeVisit, a.scheduledEnd),
  }))(homeVisit),
});

const outOfScope = () => AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشتغل على مواعيد الفرع ده.');
const sees = (a: Access, branchId: string) => [VIEW, CREATE, MANAGE, DISPATCH].some((k) => can(a, k, branchId));
const scopeOf = (a: Access, perms: string[]): 'all' | string[] => {
  const all = perms.map((k) => branchesWith(a, k));
  return all.includes('all') ? 'all' : [...new Set(all.flat() as string[])];
};

/** Releases what a booking holds: its slot and, for a home visit, the collector's day. */
export async function freeUp(db: TenantClient, apt: AptRow, timeZone: string) {
  if (apt.capacityKey) await release(db, apt.capacityKey, apt.scheduledStart);
  if (apt.homeVisit?.collector) await unassign(db, apt.homeVisit.collector.id, apt.scheduledStart, timeZone);
}

/**
 * Appointments at a branch and home-collection bookings taken by staff (phone, front desk). Each booking takes
 * one place of a slot through an atomic counter, so a slot is never overbooked. A visit to the branch is checked
 * in at arrival; a home visit is dispatched to a collector. Either one is closed by registering the order from it.
 */
@ApiTags('booking')
@TenantRoute()
@Controller('v1/appointments')
export class AppointmentsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
  ) {}

  @Get()
  @RequirePermission(VIEW, CREATE, MANAGE, DISPATCH)
  async list(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>) {
    if (q.branchId && !sees(a, q.branchId)) throw outOfScope();
    const scope = scopeOf(a, [VIEW, CREATE, MANAGE, DISPATCH]);
    return this.db.read(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const date = q.date ?? labWall(new Date(), timeZone).date;
      const base: Prisma.AppointmentWhereInput = {
        scheduledStart: { gte: labInstant(date, '00:00', timeZone), lt: labInstant(addDays(date, q.days), '00:00', timeZone) },
        ...(q.branchId ? { branchId: q.branchId } : scope === 'all' ? {} : { branchId: { in: scope } }),
        ...(q.type ? { type: q.type } : {}),
        ...(q.patientId ? { patientId: q.patientId } : {}),
      };
      const where = { ...base, ...(q.status ? { status: q.status } : {}) };
      const [rows, byStatus] = await Promise.all([
        db.appointment.findMany({ where, orderBy: [{ scheduledStart: 'asc' }, { appointmentNo: 'asc' }], take: 500, select: aptSelect }),
        db.appointment.groupBy({ by: ['status'], where: base, _count: true }),
      ]);
      return { date, days: q.days, items: rows.map((r) => aptOut(r, timeZone)), counts: Object.fromEntries(byStatus.map((s) => [s.status, s._count])) };
    });
  }

  /** Free places per slot on a day, for a branch or a home-collection zone. */
  @Get('availability')
  @RequirePermission(VIEW, CREATE, MANAGE, DISPATCH)
  async availability(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(AvailabilityQuery)) q: z.output<typeof AvailabilityQuery>) {
    if (q.zoneId) await this.entitlements.assertFeature(p.tenantId, 'module.home_collection');
    return this.db.read(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const r = await this.resource(db, a, q.branchId ? { kind: 'branch', id: q.branchId } : { kind: 'zone', id: q.zoneId! }, sees);
      const d = await scheduleOf(db, r, q.date, timeZone);
      const now = Date.now();
      return {
        ...d,
        slots: d.slots.map((s) => ({ time: s.time, endTime: labWall(s.end, timeZone).time, start: s.start, capacity: s.capacity, booked: s.booked, left: s.left, past: s.start.getTime() < now })),
      };
    });
  }

  @Get(':id')
  @RequirePermission(VIEW, CREATE, MANAGE, DISPATCH)
  async detail(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      const apt = await db.appointment.findUnique({ where: { id }, select: aptSelect });
      if (!apt) throw AppError.notFound('APPOINTMENT_NOT_FOUND', 'الميعاد مش موجود.');
      if (!sees(a, apt.branchId)) throw outOfScope();
      return aptOut(apt, (await labClock(db)).timeZone);
    });
  }

  @Post()
  @RequirePermission(CREATE)
  async create(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(CreateBody)) b: z.output<typeof CreateBody>, @Meta() meta: RequestMeta) {
    const home = b.type === 'HOME_COLLECTION';
    if (home) await this.entitlements.assertFeature(p.tenantId, 'module.home_collection');
    return this.db.tx(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const patient = await db.patient.findFirst({ where: { id: b.patientId, anonymizedAt: null }, select: { id: true, isActive: true } });
      if (!patient?.isActive) throw AppError.badRequest('PATIENT_INVALID', 'المريض مش موجود أو موقوف.');
      const r = await this.resource(db, a, home ? { kind: 'zone', id: b.zoneId! } : { kind: 'branch', id: b.branchId! }, (x, br) => can(x, CREATE, br));
      const apt = await createBooking(db, { tenantId: p.tenantId, userId: p.userId }, r, { ...b, status: 'CONFIRMED', address: b.address ?? null }, timeZone);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'appointment.create', entityType: 'Appointment', entityId: apt.id, metadata: { appointmentNo: apt.appointmentNo, type: b.type, date: b.date, time: b.time }, meta }, db);
      return apt;
    });
  }

  /** Confirms a booking that came in as a request (online). */
  @Post(':id/confirm')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  async confirm(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.change(p, a, id, MANAGE, meta, 'appointment.confirm', async (db, apt) => {
      if (apt.status !== 'REQUESTED') throw AppError.conflict('APPOINTMENT_NOT_REQUESTED', 'الميعاد ده مش مستني تأكيد.');
      await db.appointment.update({ where: { id }, data: { status: 'CONFIRMED' } });
    });
  }

  @Post(':id/check-in')
  @HttpCode(200)
  @RequirePermission(CREATE, MANAGE)
  async checkIn(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.change(p, a, id, [CREATE, MANAGE], meta, 'appointment.check_in', async (db, apt, timeZone) => {
      if (apt.type === 'HOME_COLLECTION') throw AppError.conflict('HOME_VISIT', 'الزيارة المنزلية بتتقفل من المندوب لما يسحب العينة.');
      if (apt.status !== 'REQUESTED' && apt.status !== 'CONFIRMED') throw AppError.conflict('APPOINTMENT_NOT_OPEN', 'الميعاد ده مش مفتوح.');
      if (labWall(apt.scheduledStart, timeZone).date !== labWall(new Date(), timeZone).date) {
        throw AppError.conflict('NOT_TODAY', 'تسجيل الحضور بيكون في يوم الميعاد نفسه. لو المريض جه في يوم تاني غيّر الميعاد الأول.');
      }
      await db.appointment.update({ where: { id }, data: { status: 'CHECKED_IN', checkedInAt: new Date() } });
    });
  }

  @Post(':id/reschedule')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  async reschedule(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(MoveBody)) b: z.output<typeof MoveBody>, @Meta() meta: RequestMeta) {
    return this.change(p, a, id, MANAGE, meta, 'appointment.reschedule', async (db, apt, timeZone) => {
      await moveAppointment(db, p, apt, b.date, b.time, timeZone);
      return { from: labWall(apt.scheduledStart, timeZone), to: b };
    });
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  async cancel(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReasonBody)) b: z.output<typeof ReasonBody>, @Meta() meta: RequestMeta) {
    return this.change(p, a, id, MANAGE, meta, 'appointment.cancel', async (db, apt, timeZone) => {
      await cancelAppointment(db, p, apt, b.reason, timeZone);
      return { reason: b.reason };
    });
  }

  @Post(':id/no-show')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  async noShow(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.change(p, a, id, MANAGE, meta, 'appointment.no_show', async (db, apt) => {
      if (apt.type === 'HOME_COLLECTION') throw AppError.conflict('HOME_VISIT', 'الزيارة المنزلية اللي متمتش بتتسجل من المندوب أو من شاشة التوزيع.');
      if (apt.status !== 'REQUESTED' && apt.status !== 'CONFIRMED') throw AppError.conflict('APPOINTMENT_NOT_OPEN', 'الميعاد ده مش مفتوح.');
      if (apt.scheduledStart.getTime() > Date.now()) throw AppError.conflict('NOT_YET', 'الميعاد لسه مجاش.');
      await db.appointment.update({ where: { id }, data: { status: 'NO_SHOW' } });
    });
  }

  private async change(
    p: StaffPrincipal,
    a: Access,
    id: string,
    perm: string | string[],
    meta: RequestMeta,
    action: string,
    fn: (db: TenantClient, apt: AptRow, timeZone: string) => Promise<Record<string, unknown> | void>,
  ) {
    return this.db.tx(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const perms = Array.isArray(perm) ? perm : [perm];
      await db.$executeRaw`SELECT 1 FROM "Appointment" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const apt = await db.appointment.findUnique({ where: { id }, select: aptSelect });
      if (!apt) throw AppError.notFound('APPOINTMENT_NOT_FOUND', 'الميعاد مش موجود.');
      if (!perms.some((k) => can(a, k, apt.branchId))) throw outOfScope();
      const metadata = (await fn(db, apt, timeZone)) ?? {};
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action, entityType: 'Appointment', entityId: id, metadata: { appointmentNo: apt.appointmentNo, ...metadata }, meta }, db);
      return aptOut(await db.appointment.findUniqueOrThrow({ where: { id }, select: aptSelect }), timeZone);
    });
  }

  private async resource(db: TenantClient, a: Access, r: Resource, ok: (a: Access, branchId: string) => boolean): Promise<Resource> {
    const branchId =
      r.kind === 'branch' ? r.id : (await db.coverageZone.findUnique({ where: { id: r.id }, select: { branchId: true } }))?.branchId;
    if (!branchId) throw AppError.badRequest(r.kind === 'branch' ? 'BRANCH_INVALID' : 'ZONE_INVALID', r.kind === 'branch' ? 'الفرع مش موجود.' : 'المنطقة مش موجودة.');
    if (!ok(a, branchId)) throw outOfScope();
    return r;
  }
}

/** Cancels a booking and gives back its slot (and collector day); shared with the dispatch board. */
export async function cancelAppointment(db: TenantClient, p: Actor, apt: AptRow, reason: string, timeZone: string) {
  const open = apt.status === 'REQUESTED' || apt.status === 'CONFIRMED' || (apt.status === 'CHECKED_IN' && !apt.order && apt.type !== 'HOME_COLLECTION');
  if (!open) throw AppError.conflict('APPOINTMENT_NOT_OPEN', apt.status === 'CANCELLED' ? 'الميعاد ده اتلغى قبل كده.' : 'الميعاد ده اتقفل ومينفعش يتلغى.');
  const hv = apt.homeVisit;
  if (hv && !['REQUESTED', 'ASSIGNED', 'ACCEPTED'].includes(hv.status)) throw AppError.conflict('VISIT_STARTED', 'المندوب اتحرك للزيارة. سجّلها كزيارة فشلت بدل الإلغاء.');
  await freeUp(db, apt, timeZone);
  await db.appointment.update({ where: { id: apt.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason } });
  if (hv) {
    await db.homeVisit.update({ where: { id: hv.id }, data: { status: 'CANCELLED', ...stopSharing } });
    await addEvent(db, p.tenantId, hv.id, 'CANCELLED', p.userId, { note: reason, actorType: p.actorType });
  }
}

/** Who acts on a booking: a staff member, or the patient account that made it online. */
export interface Actor {
  tenantId: string;
  userId: string;
  actorType?: ActorType;
}

/** Moves an open booking to another slot of the same branch or zone; a home visit goes back to dispatch. */
export async function moveAppointment(db: TenantClient, p: Actor, apt: AptRow, date: string, time: string, timeZone: string) {
  if (apt.status !== 'REQUESTED' && apt.status !== 'CONFIRMED') throw AppError.conflict('APPOINTMENT_NOT_OPEN', 'الميعاد ده مش مفتوح للتغيير.');
  const hv = apt.homeVisit;
  if (hv && !['REQUESTED', 'ASSIGNED', 'ACCEPTED'].includes(hv.status)) throw AppError.conflict('VISIT_STARTED', 'المندوب اتحرك للزيارة. مينفعش تتغير دلوقتي.');
  const r: Resource = hv ? { kind: 'zone', id: hv.zone.id } : { kind: 'branch', id: apt.branchId };
  const slot = await slotAt(db, r, date, time, timeZone);
  if (slot.start.getTime() === apt.scheduledStart.getTime()) throw AppError.badRequest('SAME_SLOT', 'ده نفس الميعاد الحالي.');
  await freeUp(db, apt, timeZone);
  await reserve(db, p.tenantId, keyOf(r), slot.start, slot.capacity);
  await db.appointment.update({ where: { id: apt.id }, data: { scheduledStart: slot.start, scheduledEnd: slot.end, capacityKey: keyOf(r) } });
  if (hv) {
    await db.homeVisit.update({ where: { id: hv.id }, data: { status: 'REQUESTED', collectorId: null, assignedAt: null, acceptedAt: null } });
    await addEvent(db, p.tenantId, hv.id, 'REQUESTED', p.userId, { note: `اتغير الميعاد لـ ${date} ${time}`, actorType: p.actorType });
  }
  return slot;
}

export interface BookingInput {
  patientId: string;
  type: 'BRANCH_VISIT' | 'HOME_COLLECTION';
  date: string;
  time: string;
  source: 'PHONE' | 'WALK_IN' | 'ONLINE';
  status: 'REQUESTED' | 'CONFIRMED';
  notes: string | null;
  address: { text: string; notes: string | null; phone: string; latitude: string | null; longitude: string | null } | null;
  accountId?: string;
  requestedItems?: Prisma.InputJsonValue;
  quotedTotal?: string;
}

/**
 * Takes one place of the slot (atomic counter: never overbooked) and creates the booking, plus the home visit
 * for a home collection. The caller has checked the patient and that the branch or zone may be used.
 */
export async function createBooking(db: TenantClient, p: Actor, r: Resource, b: BookingInput, timeZone: string) {
  const home = r.kind === 'zone';
  const slot = await slotAt(db, r, b.date, b.time, timeZone);
  await reserve(db, p.tenantId, keyOf(r), slot.start, slot.capacity);
  const zone = home ? await db.coverageZone.findUniqueOrThrow({ where: { id: r.id }, select: { branchId: true, travelFee: true } }) : null;
  const appointmentNo = await nextNumber(db, p.tenantId, 'APT', timeZone);
  const staff = (p.actorType ?? 'STAFF') === 'STAFF';
  const apt = await db.appointment.create({
    data: {
      tenantId: p.tenantId, appointmentNo, patientId: b.patientId, branchId: zone?.branchId ?? r.id, type: b.type, source: b.source, status: b.status,
      scheduledStart: slot.start, scheduledEnd: slot.end, capacityKey: keyOf(r), notes: b.notes, createdById: staff ? p.userId : null,
      accountId: b.accountId ?? null, requestedItems: b.requestedItems, quotedTotal: b.quotedTotal ?? null,
    },
    select: { id: true },
  });
  if (home && zone) {
    if (!b.address) throw AppError.badRequest('ADDRESS_REQUIRED', 'اكتب عنوان الزيارة.');
    const visitNo = await nextNumber(db, p.tenantId, 'HV', timeZone);
    const v = await db.homeVisit.create({
      data: {
        tenantId: p.tenantId, visitNo, appointmentId: apt.id, patientId: b.patientId, zoneId: r.id, addressText: b.address.text, addressNotes: b.address.notes,
        contactPhone: b.address.phone, latitude: b.address.latitude, longitude: b.address.longitude, travelFee: zone.travelFee,
      },
      select: { id: true },
    });
    await addEvent(db, p.tenantId, v.id, 'REQUESTED', p.userId, { actorType: p.actorType });
  }
  return aptOut(await db.appointment.findUniqueOrThrow({ where: { id: apt.id }, select: aptSelect }), timeZone);
}

