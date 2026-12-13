import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Amount, money } from '../common/money.js';
import { publicHost } from '../common/public-host.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { RequireFeature } from '../entitlements/entitlements.service.js';
import { labClock } from '../finance/numbering.js';
import type { HomeVisitStatus, Prisma } from '../generated/prisma/client.js';
import { day } from '../inventory/stock.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { aptOut, aptSelect, cancelAppointment, Coord as RangedCoord, CREATE, DISPATCH, MANAGE, VIEW } from './appointments.controller.js';
import { keyOf } from './capacity.js';
import { addDays, labInstant, labWall } from './clock.js';
import { uniqueDays, Window } from './schedule.controller.js';
import { VisitTrackLinks } from './track-links.js';
import { MIN_PING_MS, SHARING, stopSharing } from './tracking.js';
import { addEvent, assign, unassign } from './visits.js';

const CONFIGURE = 'homevisits.configure';
const COLLECT = 'specimens.collect';

const Districts = z.array(z.string().trim().min(2).max(80)).max(100).default([]);
const ZoneFields = {
  nameAr: z.string().trim().min(2, 'اكتب اسم المنطقة').max(100),
  nameEn: z
    .string()
    .trim()
    .max(100)
    .nullable()
    .optional()
    .transform((v) => v || null),
  districts: Districts,
  travelFee: Amount,
  slotMinutes: z.number().int().min(15, 'أقل مدة 15 دقيقة').max(480),
  capacityPerSlot: z.number().int().min(1, 'لازم زيارة واحدة على الأقل').max(100),
  hours: z.array(Window).max(7).refine(uniqueDays, 'كل يوم يتكتب مرة واحدة'),
};
const ZoneBody = z.object({ branchId: z.uuid(), ...ZoneFields }).strict();
const ZoneEdit = z.object({ ...ZoneFields, isActive: z.boolean() }).strict();
const CollectorFields = {
  zoneIds: z.array(z.uuid()).min(1, 'اختار منطقة واحدة على الأقل').max(50),
  maxVisitsPerDay: z.number().int().min(1).max(100),
  vehicleType: z
    .string()
    .trim()
    .max(60)
    .nullable()
    .optional()
    .transform((v) => v || null),
};
const CollectorBody = z.object({ userId: z.uuid(), ...CollectorFields }).strict();
const CollectorEdit = z.object({ ...CollectorFields, isAvailable: z.boolean() }).strict();
const BoardQuery = z.object({
  date: day.optional(),
  zoneId: z.uuid().optional(),
  status: z.enum(['REQUESTED', 'ASSIGNED', 'ACCEPTED', 'EN_ROUTE', 'ARRIVED', 'COLLECTED', 'DELIVERED_TO_LAB', 'CANCELLED', 'FAILED']).optional(),
});
const AssignBody = z.object({ collectorId: z.uuid() }).strict();
const ReasonBody = z.object({ reason: z.string().trim().min(3, 'اكتب السبب').max(300) }).strict();
const Coord = z.string().regex(/^-?\d{1,3}(\.\d{1,6})?$/, 'إحداثيات مش صحيحة');
const StepBody = z
  .object({
    note: z.string().trim().max(300).optional(),
    reason: z.string().trim().min(3, 'اكتب السبب').max(300).optional(),
    latitude: Coord.optional(),
    longitude: Coord.optional(),
  })
  .strict()
  .refine((b) => !!b.latitude === !!b.longitude, 'ابعت خط الطول والعرض مع بعض');
const TaskQuery = z.object({ date: day.optional() });
const PingBody = z.object({ latitude: RangedCoord(-90, 90), longitude: RangedCoord(-180, 180) }).strict();

const zoneSelect = {
  id: true, branchId: true, nameAr: true, nameEn: true, area: true, travelFee: true, slotMinutes: true, capacityPerSlot: true, isActive: true,
  branch: { select: { id: true, nameAr: true } },
  zoneWorkingHours: { orderBy: { weekday: 'asc' }, select: { weekday: true, opensAt: true, closesAt: true } },
  _count: { select: { collectorZones: true } },
} satisfies Prisma.CoverageZoneSelect;
type ZoneRow = Prisma.CoverageZoneGetPayload<{ select: typeof zoneSelect }>;
const zoneOut = ({ area, travelFee, zoneWorkingHours, _count, ...z }: ZoneRow) => ({
  ...z,
  districts: ((area as { districts?: string[] } | null)?.districts ?? []).filter((d) => typeof d === 'string'),
  travelFee: money(travelFee.toString()),
  hours: zoneWorkingHours,
  collectors: _count.collectorZones,
});
/** Zones are named lists of districts. Drawing them on a map needs a maps provider key, which is not set up. */
const areaOf = (districts: string[]) => ({ kind: 'districts', districts });

const collectorSelect = {
  id: true, maxVisitsPerDay: true, isAvailable: true, vehicleType: true, lastSeenAt: true,
  user: { select: { id: true, fullNameAr: true, phone: true, isActive: true } },
  collectorZones: { select: { zone: { select: { id: true, nameAr: true, branchId: true } } } },
} satisfies Prisma.CollectorProfileSelect;
type CollectorRow = Prisma.CollectorProfileGetPayload<{ select: typeof collectorSelect }>;
const collectorOut = ({ collectorZones, ...c }: CollectorRow) => ({ ...c, zones: collectorZones.map((z) => z.zone) });

const outOfScope = () => AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشتغل على مناطق الفرع ده.');
const scopeOf = (a: Access, perms: string[]): 'all' | string[] => {
  const all = perms.map((k) => branchesWith(a, k));
  return all.includes('all') ? 'all' : [...new Set(all.flat() as string[])];
};

async function zonesIn(db: TenantClient, a: Access, ids: string[]) {
  const zones = await db.coverageZone.findMany({ where: { id: { in: ids } }, select: { id: true, branchId: true } });
  if (zones.length !== new Set(ids).size) throw AppError.badRequest('ZONE_INVALID', 'منطقة من المناطق مش موجودة.');
  if (zones.some((z) => !can(a, CONFIGURE, z.branchId))) throw outOfScope();
}

/** Lab-day window [start, end) of a date. */
const dayWindow = (date: string, timeZone: string) => ({ gte: labInstant(date, '00:00', timeZone), lt: labInstant(addDays(date, 1), '00:00', timeZone) });

/**
 * Home collection set-up and dispatch: coverage zones (districts, travel fee, hours, visits per slot), sample
 * collectors and the zones they cover, and the day's board where visits are assigned to collectors.
 */
@ApiTags('home-collection')
@TenantRoute()
@RequireFeature('module.home_collection')
@Controller('v1/home-collection')
export class HomeCollectionController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly links: VisitTrackLinks,
  ) {}

  @Get('zones')
  @RequirePermission(CONFIGURE, DISPATCH, VIEW, CREATE, MANAGE)
  async zones(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access) {
    const scope = scopeOf(a, [CONFIGURE, DISPATCH, VIEW, CREATE, MANAGE]);
    return this.db.read(p.tenantId, async (db) => {
      const rows = await db.coverageZone.findMany({ where: scope === 'all' ? {} : { branchId: { in: scope } }, orderBy: [{ isActive: 'desc' }, { nameAr: 'asc' }], select: zoneSelect });
      return { items: rows.map(zoneOut) };
    });
  }

  @Post('zones')
  @RequirePermission(CONFIGURE)
  async createZone(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(ZoneBody)) b: z.output<typeof ZoneBody>, @Meta() meta: RequestMeta) {
    if (!can(a, CONFIGURE, b.branchId)) throw outOfScope();
    return this.db.tx(p.tenantId, async (db) => {
      const branch = await db.branch.findUnique({ where: { id: b.branchId }, select: { isActive: true } });
      if (!branch?.isActive) throw AppError.badRequest('BRANCH_INVALID', 'الفرع مش موجود أو موقوف.');
      const z = await db.coverageZone.create({
        data: {
          tenantId: p.tenantId, branchId: b.branchId, nameAr: b.nameAr, nameEn: b.nameEn ?? b.nameAr, area: areaOf(b.districts), travelFee: b.travelFee,
          slotMinutes: b.slotMinutes, capacityPerSlot: b.capacityPerSlot,
        },
        select: { id: true },
      });
      if (b.hours.length) await db.zoneWorkingHours.createMany({ data: b.hours.map((h) => ({ tenantId: p.tenantId, zoneId: z.id, ...h })) });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'home_collection.zone.create', entityType: 'CoverageZone', entityId: z.id, metadata: { nameAr: b.nameAr, travelFee: b.travelFee }, meta }, db);
      return zoneOut(await db.coverageZone.findUniqueOrThrow({ where: { id: z.id }, select: zoneSelect }));
    });
  }

  @Put('zones/:id')
  @RequirePermission(CONFIGURE)
  async editZone(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ZoneEdit)) b: z.output<typeof ZoneEdit>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const z = await db.coverageZone.findUnique({ where: { id }, select: { branchId: true } });
      if (!z) throw AppError.notFound('ZONE_NOT_FOUND', 'المنطقة مش موجودة.');
      if (!can(a, CONFIGURE, z.branchId)) throw outOfScope();
      await db.coverageZone.update({
        where: { id },
        data: { nameAr: b.nameAr, nameEn: b.nameEn ?? b.nameAr, area: areaOf(b.districts), travelFee: b.travelFee, slotMinutes: b.slotMinutes, capacityPerSlot: b.capacityPerSlot, isActive: b.isActive },
      });
      await db.zoneWorkingHours.deleteMany({ where: { zoneId: id } });
      if (b.hours.length) await db.zoneWorkingHours.createMany({ data: b.hours.map((h) => ({ tenantId: p.tenantId, zoneId: id, ...h })) });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'home_collection.zone.update', entityType: 'CoverageZone', entityId: id, metadata: { travelFee: b.travelFee, isActive: b.isActive }, meta }, db);
      return zoneOut(await db.coverageZone.findUniqueOrThrow({ where: { id }, select: zoneSelect }));
    });
  }

  @Get('collectors')
  @RequirePermission(CONFIGURE, DISPATCH)
  async collectors(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, async (db) => {
      const rows = await db.collectorProfile.findMany({ orderBy: { user: { fullNameAr: 'asc' } }, select: collectorSelect });
      return { items: rows.map(collectorOut) };
    });
  }

  /** Active staff who are not collectors yet. */
  @Get('collectors/candidates')
  @RequirePermission(CONFIGURE)
  async candidates(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, async (db) => ({
      items: await db.user.findMany({ where: { isActive: true, collectorProfile: { is: null } }, orderBy: { fullNameAr: 'asc' }, take: 500, select: { id: true, fullNameAr: true, phone: true } }),
    }));
  }

  @Post('collectors')
  @RequirePermission(CONFIGURE)
  async addCollector(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(CollectorBody)) b: z.output<typeof CollectorBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const user = await db.user.findUnique({ where: { id: b.userId }, select: { isActive: true } });
      if (!user?.isActive) throw AppError.badRequest('USER_INVALID', 'الموظف مش موجود أو موقوف.');
      if (await db.collectorProfile.findFirst({ where: { userId: b.userId }, select: { id: true } })) throw AppError.conflict('COLLECTOR_EXISTS', 'الموظف ده متسجل مندوب بالفعل.');
      await zonesIn(db, a, b.zoneIds);
      const c = await db.collectorProfile.create({ data: { tenantId: p.tenantId, userId: b.userId, maxVisitsPerDay: b.maxVisitsPerDay, vehicleType: b.vehicleType }, select: { id: true } });
      await db.collectorZone.createMany({ data: [...new Set(b.zoneIds)].map((zoneId) => ({ tenantId: p.tenantId, collectorId: c.id, zoneId })) });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'home_collection.collector.create', entityType: 'CollectorProfile', entityId: c.id, metadata: { userId: b.userId, zoneIds: b.zoneIds }, meta }, db);
      return collectorOut(await db.collectorProfile.findUniqueOrThrow({ where: { id: c.id }, select: collectorSelect }));
    });
  }

  @Put('collectors/:id')
  @RequirePermission(CONFIGURE)
  async editCollector(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CollectorEdit)) b: z.output<typeof CollectorEdit>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const c = await db.collectorProfile.findUnique({ where: { id }, select: { collectorZones: { select: { zoneId: true } } } });
      if (!c) throw AppError.notFound('COLLECTOR_NOT_FOUND', 'المندوب مش موجود.');
      await zonesIn(db, a, [...new Set([...b.zoneIds, ...c.collectorZones.map((z) => z.zoneId)])]);
      await db.collectorProfile.update({ where: { id }, data: { maxVisitsPerDay: b.maxVisitsPerDay, vehicleType: b.vehicleType, isAvailable: b.isAvailable } });
      await db.collectorZone.deleteMany({ where: { collectorId: id } });
      await db.collectorZone.createMany({ data: [...new Set(b.zoneIds)].map((zoneId) => ({ tenantId: p.tenantId, collectorId: id, zoneId })) });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'home_collection.collector.update', entityType: 'CollectorProfile', entityId: id, metadata: { zoneIds: b.zoneIds, isAvailable: b.isAvailable }, meta }, db);
      return collectorOut(await db.collectorProfile.findUniqueOrThrow({ where: { id }, select: collectorSelect }));
    });
  }

  /** The day's visits and the collectors who can take them, with how many visits each already has that day. */
  @Get('visits')
  @RequirePermission(DISPATCH)
  async board(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(BoardQuery)) q: z.output<typeof BoardQuery>) {
    const scope = branchesWith(a, DISPATCH);
    return this.db.read(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const date = q.date ?? labWall(new Date(), timeZone).date;
      const inScope: Prisma.AppointmentWhereInput = scope === 'all' ? {} : { branchId: { in: scope } };
      const base: Prisma.AppointmentWhereInput = { ...inScope, type: 'HOME_COLLECTION', scheduledStart: dayWindow(date, timeZone), ...(q.zoneId ? { homeVisit: { zoneId: q.zoneId } } : {}) };
      const [rows, statuses, collectors] = await Promise.all([
        db.appointment.findMany({ where: { ...base, ...(q.status ? { homeVisit: { ...(q.zoneId ? { zoneId: q.zoneId } : {}), status: q.status } } : {}) }, orderBy: [{ scheduledStart: 'asc' }, { appointmentNo: 'asc' }], take: 500, select: aptSelect }),
        db.homeVisit.groupBy({ by: ['status'], where: { appointment: base }, _count: true }),
        db.collectorProfile.findMany({
          where: { user: { isActive: true }, ...(scope === 'all' ? {} : { collectorZones: { some: { zone: { branchId: { in: scope } } } } }) },
          orderBy: { user: { fullNameAr: 'asc' } },
          select: collectorSelect,
        }),
      ]);
      const dayKeyStart = labInstant(date, '00:00', timeZone);
      const used = await db.capacityUsage.findMany({ where: { slotStart: dayKeyStart, resourceKey: { in: collectors.map((c) => keyOf({ kind: 'collector', id: c.id })) } }, select: { resourceKey: true, booked: true } });
      const usedBy = new Map(used.map((u) => [u.resourceKey, u.booked]));
      return {
        date,
        items: rows.map((r) => aptOut(r, timeZone)),
        counts: Object.fromEntries(statuses.map((s) => [s.status, s._count])),
        collectors: collectors.map((c) => ({ ...collectorOut(c), visitsToday: usedBy.get(keyOf({ kind: 'collector', id: c.id })) ?? 0 })),
      };
    });
  }

  /** Assigns a visit, or moves it to another collector. */
  @Post('visits/:id/assign')
  @HttpCode(200)
  @RequirePermission(DISPATCH)
  async assign(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(AssignBody)) b: z.output<typeof AssignBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const apt = await lockedVisit(db, a, id);
      const hv = apt.homeVisit!;
      if (!['REQUESTED', 'ASSIGNED', 'ACCEPTED'].includes(hv.status) || !['REQUESTED', 'CONFIRMED'].includes(apt.status)) {
        throw AppError.conflict('VISIT_NOT_ASSIGNABLE', 'الزيارة دي مش مفتوحة للتوزيع.');
      }
      if (hv.collector?.id === b.collectorId) throw AppError.badRequest('SAME_COLLECTOR', 'الزيارة متوزعة على المندوب ده بالفعل.');
      const c = await db.collectorProfile.findUnique({
        where: { id: b.collectorId },
        select: { id: true, isAvailable: true, maxVisitsPerDay: true, user: { select: { isActive: true, fullNameAr: true } }, collectorZones: { where: { zoneId: hv.zone.id }, select: { zoneId: true } } },
      });
      if (!c || !c.user.isActive) throw AppError.badRequest('COLLECTOR_INVALID', 'المندوب مش موجود أو موقوف.');
      if (!c.isAvailable) throw AppError.conflict('COLLECTOR_UNAVAILABLE', 'المندوب ده متسجل مش متاح.');
      if (!c.collectorZones.length) throw AppError.conflict('ZONE_NOT_COVERED', 'المندوب ده مش بيغطي المنطقة دي.');
      const clash = await db.homeVisit.findFirst({
        where: { collectorId: c.id, id: { not: hv.id }, status: { in: ['ASSIGNED', 'ACCEPTED', 'EN_ROUTE', 'ARRIVED'] }, appointment: { scheduledStart: apt.scheduledStart } },
        select: { visitNo: true },
      });
      if (clash) throw AppError.conflict('COLLECTOR_BUSY', `المندوب عنده زيارة تانية في نفس الميعاد (${clash.visitNo}).`);
      if (hv.collector) await unassign(db, hv.collector.id, apt.scheduledStart, timeZone);
      await assign(db, p.tenantId, c.id, c.maxVisitsPerDay, apt.scheduledStart, timeZone);
      await db.homeVisit.update({ where: { id: hv.id }, data: { collectorId: c.id, status: 'ASSIGNED', assignedAt: new Date(), acceptedAt: null } });
      await addEvent(db, p.tenantId, hv.id, 'ASSIGNED', p.userId, { note: c.user.fullNameAr });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: hv.collector ? 'home_visit.reassign' : 'home_visit.assign', entityType: 'HomeVisit', entityId: hv.id, metadata: { collectorId: c.id, from: hv.collector?.id ?? null }, meta }, db);
      return aptOut(await db.appointment.findUniqueOrThrow({ where: { id: apt.id }, select: aptSelect }), timeZone);
    });
  }

  @Post('visits/:id/cancel')
  @HttpCode(200)
  @RequirePermission(DISPATCH)
  async cancel(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReasonBody)) b: z.output<typeof ReasonBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const apt = await lockedVisit(db, a, id);
      await cancelAppointment(db, p, apt, b.reason, timeZone);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'home_visit.cancel', entityType: 'HomeVisit', entityId: id, metadata: { reason: b.reason }, meta }, db);
      return aptOut(await db.appointment.findUniqueOrThrow({ where: { id: apt.id }, select: aptSelect }), timeZone);
    });
  }

  /**
   * A link the lab sends the patient (its own WhatsApp, or copied) to follow the visit: who is coming, whether
   * they set off, roughly how far they are. A new link stops the old one.
   */
  @Post('visits/:id/track-link')
  @HttpCode(200)
  @RequirePermission(DISPATCH)
  async trackLink(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const apt = await lockedVisit(db, a, id);
      const hv = apt.homeVisit!;
      if (['CANCELLED', 'FAILED', 'DELIVERED_TO_LAB'].includes(hv.status)) throw AppError.conflict('VISIT_CLOSED', 'الزيارة دي خلصت، مفيش حاجة تتابَع.');
      const link = await this.links.issue(db, hv.id, apt.scheduledEnd, publicHost(req));
      const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true } });
      const when = apt.scheduledStart.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', timeZone });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'home_visit.track_link', entityType: 'HomeVisit', entityId: hv.id, meta }, db);
      return {
        url: link.url,
        expiresAt: link.expiresAt,
        // nothing medical: the lab, the day and a link
        message: `${lab.nameAr}: تقدر تتابع زيارة سحب العينة يوم ${when} من الرابط ده، وتعرف المندوب اتحرك ولا لسه:\n${link.url}`,
        whatsappTo: hv.contactPhone ? hv.contactPhone.replace(/\D/g, '').replace(/^0(?=1\d{9}$)/, '20') : null,
      };
    });
  }

  @Get('visits/:id/events')
  @RequirePermission(DISPATCH)
  async events(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      const v = await db.homeVisit.findUnique({ where: { id }, select: { zone: { select: { branchId: true } } } });
      if (!v) throw AppError.notFound('VISIT_NOT_FOUND', 'الزيارة مش موجودة.');
      if (!can(a, DISPATCH, v.zone.branchId)) throw outOfScope();
      return { items: await timeline(db, id) };
    });
  }
}

async function timeline(db: TenantClient, homeVisitId: string) {
  const rows = await db.homeVisitEvent.findMany({ where: { homeVisitId }, orderBy: { at: 'asc' }, select: { id: true, status: true, note: true, at: true, actorId: true } });
  const ids = [...new Set(rows.map((r) => r.actorId).filter((x): x is string => !!x))];
  const names = new Map((await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullNameAr: true } })).map((u) => [u.id, u.fullNameAr]));
  return rows.map(({ actorId, ...r }) => ({ ...r, by: actorId ? (names.get(actorId) ?? null) : null }));
}

/** Locks the appointment behind a home visit (by visit id) and checks dispatch scope. */
async function lockedVisit(db: TenantClient, a: Access, visitId: string) {
  const v = await db.homeVisit.findUnique({ where: { id: visitId }, select: { appointmentId: true } });
  if (!v) throw AppError.notFound('VISIT_NOT_FOUND', 'الزيارة مش موجودة.');
  await db.$executeRaw`SELECT 1 FROM "Appointment" WHERE "id" = ${v.appointmentId}::uuid FOR UPDATE`;
  const apt = await db.appointment.findUniqueOrThrow({ where: { id: v.appointmentId }, select: aptSelect });
  if (!can(a, DISPATCH, apt.branchId)) throw outOfScope();
  return apt;
}

type Step = 'accept' | 'decline' | 'start' | 'arrive' | 'collect' | 'deliver' | 'fail';
const STEPS: Record<Step, { from: HomeVisitStatus[]; to: HomeVisitStatus; today?: boolean; reason?: boolean }> = {
  accept: { from: ['ASSIGNED'], to: 'ACCEPTED' },
  decline: { from: ['ASSIGNED', 'ACCEPTED'], to: 'REQUESTED', reason: true },
  start: { from: ['ACCEPTED'], to: 'EN_ROUTE', today: true },
  arrive: { from: ['EN_ROUTE'], to: 'ARRIVED', today: true },
  collect: { from: ['ARRIVED'], to: 'COLLECTED', today: true },
  deliver: { from: ['COLLECTED'], to: 'DELIVERED_TO_LAB' },
  fail: { from: ['ACCEPTED', 'EN_ROUTE', 'ARRIVED'], to: 'FAILED', reason: true },
};

/**
 * The collector's own list: only visits assigned to the signed-in collector. Each step is recorded on the visit's
 * timeline with the time and, when the phone shares it, the location.
 */
@ApiTags('home-collection')
@TenantRoute()
@RequireFeature('module.home_collection')
@Controller('v1/collector/tasks')
export class CollectorTasksController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission(COLLECT)
  async list(@CurrentStaff() p: StaffPrincipal, @Query(new ZodPipe(TaskQuery)) q: z.output<typeof TaskQuery>) {
    return this.db.read(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const me = await profileOf(db, p.userId);
      const date = q.date ?? labWall(new Date(), timeZone).date;
      const rows = await db.appointment.findMany({
        where: { type: 'HOME_COLLECTION', scheduledStart: dayWindow(date, timeZone), homeVisit: { collectorId: me.id, status: { not: 'CANCELLED' } } },
        orderBy: { scheduledStart: 'asc' },
        select: aptSelect,
      });
      return { date, collector: { id: me.id, isAvailable: me.isAvailable }, items: rows.map((r) => aptOut(r, timeZone)) };
    });
  }

  @Get(':id/events')
  @RequirePermission(COLLECT)
  async events(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      const me = await profileOf(db, p.userId);
      const v = await db.homeVisit.findFirst({ where: { id, collectorId: me.id }, select: { id: true } });
      if (!v) throw AppError.notFound('VISIT_NOT_FOUND', 'الزيارة دي مش عليك.');
      return { items: await timeline(db, id) };
    });
  }

  /**
   * Where the collector's phone is, sent every so often while they are on the way, and only then. Kept on the
   * visit (just the last position) and cleared once they arrive or the visit ends.
   */
  @Post(':id/location')
  @HttpCode(200)
  @RequirePermission(COLLECT)
  async location(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PingBody)) b: z.output<typeof PingBody>) {
    return this.db.tx(p.tenantId, async (db) => {
      const me = await profileOf(db, p.userId);
      const hv = await db.homeVisit.findFirst({ where: { id, collectorId: me.id }, select: { status: true, trackedAt: true } });
      if (!hv) throw AppError.notFound('VISIT_NOT_FOUND', 'الزيارة دي مش عليك.');
      if (!SHARING.includes(hv.status)) return { saved: false, sharing: false };
      const now = new Date();
      if (hv.trackedAt && now.getTime() - hv.trackedAt.getTime() < MIN_PING_MS) return { saved: false, sharing: true };
      await db.homeVisit.update({ where: { id }, data: { trackLatitude: b.latitude, trackLongitude: b.longitude, trackedAt: now } });
      await db.collectorProfile.update({ where: { id: me.id }, data: { lastLatitude: b.latitude, lastLongitude: b.longitude, lastSeenAt: now } });
      return { saved: true, sharing: true };
    });
  }

  @Post(':id/:step')
  @HttpCode(200)
  @RequirePermission(COLLECT)
  async step(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Param('step') step: string, @Body(new ZodPipe(StepBody)) b: z.output<typeof StepBody>, @Meta() meta: RequestMeta) {
    const rule = Object.hasOwn(STEPS, step) ? STEPS[step as Step] : null;
    if (!rule) throw AppError.notFound('NOT_FOUND', 'الخطوة دي مش موجودة.');
    if (rule.reason && !b.reason) throw AppError.badRequest('VALIDATION_FAILED', 'اكتب السبب.', { fields: { reason: 'اكتب السبب' } });
    return this.db.tx(p.tenantId, async (db) => {
      const { timeZone } = await labClock(db);
      const me = await profileOf(db, p.userId);
      const v = await db.homeVisit.findFirst({ where: { id, collectorId: me.id }, select: { appointmentId: true } });
      if (!v) throw AppError.notFound('VISIT_NOT_FOUND', 'الزيارة دي مش عليك.');
      await db.$executeRaw`SELECT 1 FROM "Appointment" WHERE "id" = ${v.appointmentId}::uuid FOR UPDATE`;
      const apt = await db.appointment.findUniqueOrThrow({ where: { id: v.appointmentId }, select: aptSelect });
      const hv = apt.homeVisit!;
      if (hv.collector?.id !== me.id) throw AppError.notFound('VISIT_NOT_FOUND', 'الزيارة دي مش عليك.');
      if (!rule.from.includes(hv.status)) throw AppError.conflict('VISIT_STEP_INVALID', 'الخطوة دي مش مناسبة لحالة الزيارة دلوقتي.', { status: hv.status });
      if (rule.today && labWall(apt.scheduledStart, timeZone).date !== labWall(new Date(), timeZone).date) {
        throw AppError.conflict('NOT_TODAY', 'الزيارة دي مش النهارده.');
      }
      const now = new Date();
      const data: Prisma.HomeVisitUncheckedUpdateInput = { status: rule.to };
      if (step === 'accept') data.acceptedAt = now;
      if (step === 'arrive') data.arrivedAt = now;
      if (step === 'collect') data.collectedAt = now;
      if (step === 'deliver') Object.assign(data, { deliveredAt: now, deliveredToBranchId: apt.branchId });
      if (step === 'fail') data.failureReason = b.reason;
      // the position is shared from setting off until arrival, and not kept after
      if (step === 'start') Object.assign(data, b.latitude && b.longitude ? { trackLatitude: b.latitude, trackLongitude: b.longitude, trackedAt: now } : stopSharing);
      else Object.assign(data, stopSharing);
      if (step === 'decline') {
        Object.assign(data, { collectorId: null, assignedAt: null, acceptedAt: null });
        await unassign(db, me.id, apt.scheduledStart, timeZone);
      }
      await db.homeVisit.update({ where: { id }, data });
      // The sample is with the lab once collected; the visit is closed when reception registers the order from it.
      if (step === 'collect') await db.appointment.update({ where: { id: apt.id }, data: { status: 'CHECKED_IN', checkedInAt: now } });
      if (step === 'fail') await db.appointment.update({ where: { id: apt.id }, data: { status: 'NO_SHOW', cancelReason: b.reason } });
      if (b.latitude && b.longitude) await db.collectorProfile.update({ where: { id: me.id }, data: { lastLatitude: b.latitude, lastLongitude: b.longitude, lastSeenAt: now } });
      await addEvent(db, p.tenantId, id, step === 'decline' ? 'REQUESTED' : rule.to, p.userId, { note: b.reason ?? b.note ?? (step === 'decline' ? 'المندوب اعتذر' : null), latitude: b.latitude, longitude: b.longitude });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: `home_visit.${step}`, entityType: 'HomeVisit', entityId: id, metadata: { visitNo: hv.visitNo, ...(b.reason ? { reason: b.reason } : {}) }, meta }, db);
      return aptOut(await db.appointment.findUniqueOrThrow({ where: { id: apt.id }, select: aptSelect }), timeZone);
    });
  }
}

async function profileOf(db: TenantClient, userId: string) {
  const me = await db.collectorProfile.findFirst({ where: { userId }, select: { id: true, isAvailable: true } });
  if (!me) throw AppError.forbidden('NOT_A_COLLECTOR', 'حسابك مش متسجل كمندوب سحب.');
  return me;
}
