import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { labClock } from '../finance/numbering.js';
import { asDate, day, dayOf } from '../inventory/stock.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { addDays, HHMM, labInstant, labWall, minutesOf } from './clock.js';

const CONFIGURE = 'appointments.configure';
const READERS = ['appointments.view', 'appointments.create', 'appointments.manage', CONFIGURE] as const;

export const Window = z
  .object({ weekday: z.number().int().min(0).max(6), opensAt: HHMM, closesAt: HHMM })
  .strict()
  .refine((w) => minutesOf(w.opensAt) < minutesOf(w.closesAt), { message: 'وقت القفل لازم يكون بعد وقت الفتح', path: ['closesAt'] });
const Day = z
  .object({
    weekday: z.number().int().min(0).max(6),
    opensAt: HHMM,
    closesAt: HHMM,
    slotMinutes: z.number().int().min(5, 'أقل مدة 5 دقايق').max(240),
    capacityPerSlot: z.number().int().min(1, 'لازم مكان واحد على الأقل').max(500),
  })
  .strict()
  .refine((w) => minutesOf(w.closesAt) - minutesOf(w.opensAt) >= w.slotMinutes, { message: 'الفترة أقصر من ميعاد واحد', path: ['closesAt'] });
export const uniqueDays = <T extends { weekday: number }>(days: T[]) => new Set(days.map((d) => d.weekday)).size === days.length;
const HoursBody = z.object({ days: z.array(Day).max(7).refine(uniqueDays, 'كل يوم يتكتب مرة واحدة') }).strict();
const ClosureBody = z
  .object({
    date: day,
    reasonAr: z
      .string()
      .trim()
      .max(200)
      .nullable()
      .optional()
      .transform((v) => v || null),
  })
  .strict();

const outOfScope = () => AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تضبط مواعيد الفرع ده.');

/** Working hours, slot length and places per slot of each branch, and the days a branch is closed. */
@ApiTags('booking')
@TenantRoute()
@Controller('v1/booking/branches/:branchId')
export class ScheduleController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get('hours')
  @RequirePermission('appointments.view', 'appointments.create', 'appointments.manage', CONFIGURE)
  async hours(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('branchId', ParseUUIDPipe) branchId: string) {
    if (!READERS.some((k) => can(a, k, branchId))) throw outOfScope();
    return this.db.read(p.tenantId, async (db) => {
      await branchOf(db, branchId);
      const { timeZone } = await labClock(db);
      const today = labWall(new Date(), timeZone).date;
      const [days, closures] = await Promise.all([
        db.branchWorkingHours.findMany({ where: { branchId }, orderBy: { weekday: 'asc' }, select: { weekday: true, opensAt: true, closesAt: true, slotMinutes: true, capacityPerSlot: true } }),
        db.branchClosure.findMany({ where: { branchId, date: { gte: asDate(today) } }, orderBy: { date: 'asc' }, take: 60, select: { id: true, date: true, reasonAr: true } }),
      ]);
      return { branchId, days, closures: closures.map((c) => ({ ...c, date: dayOf(c.date) })) };
    });
  }

  /** Replaces the weekly hours. Existing bookings stay as they are. */
  @Put('hours')
  @RequirePermission(CONFIGURE)
  async setHours(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('branchId', ParseUUIDPipe) branchId: string, @Body(new ZodPipe(HoursBody)) b: z.output<typeof HoursBody>, @Meta() meta: RequestMeta) {
    if (!can(a, CONFIGURE, branchId)) throw outOfScope();
    return this.db.tx(p.tenantId, async (db) => {
      await branchOf(db, branchId);
      await db.branchWorkingHours.deleteMany({ where: { branchId } });
      if (b.days.length) await db.branchWorkingHours.createMany({ data: b.days.map((d) => ({ tenantId: p.tenantId, branchId, ...d })) });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'booking.hours.update', entityType: 'Branch', entityId: branchId, metadata: { days: b.days }, meta }, db);
      return { branchId, days: [...b.days].sort((x, y) => x.weekday - y.weekday) };
    });
  }

  /** Closes the branch on a day. Bookings already on that day are counted so staff can call those patients. */
  @Post('closures')
  @RequirePermission(CONFIGURE)
  async close(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('branchId', ParseUUIDPipe) branchId: string, @Body(new ZodPipe(ClosureBody)) b: z.output<typeof ClosureBody>, @Meta() meta: RequestMeta) {
    if (!can(a, CONFIGURE, branchId)) throw outOfScope();
    return this.db.tx(p.tenantId, async (db) => {
      await branchOf(db, branchId);
      const { timeZone } = await labClock(db);
      if (b.date < labWall(new Date(), timeZone).date) throw AppError.badRequest('DATE_PAST', 'اليوم ده فات.');
      const exists = await db.branchClosure.findFirst({ where: { branchId, date: asDate(b.date) }, select: { id: true } });
      if (exists) throw AppError.conflict('CLOSURE_EXISTS', 'الفرع متسجل مقفول اليوم ده بالفعل.');
      const c = await db.branchClosure.create({ data: { tenantId: p.tenantId, branchId, date: asDate(b.date), reasonAr: b.reasonAr }, select: { id: true, date: true, reasonAr: true } });
      const affected = await db.appointment.count({
        where: { branchId, status: { in: ['REQUESTED', 'CONFIRMED'] }, scheduledStart: { gte: labInstant(b.date, '00:00', timeZone), lt: labInstant(addDays(b.date, 1), '00:00', timeZone) } },
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'booking.closure.create', entityType: 'Branch', entityId: branchId, metadata: { date: b.date, affected }, meta }, db);
      return { ...c, date: b.date, affected };
    });
  }

  @Delete('closures/:id')
  @HttpCode(200)
  @RequirePermission(CONFIGURE)
  async reopen(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('branchId', ParseUUIDPipe) branchId: string, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    if (!can(a, CONFIGURE, branchId)) throw outOfScope();
    return this.db.tx(p.tenantId, async (db) => {
      const c = await db.branchClosure.findFirst({ where: { id, branchId }, select: { id: true, date: true } });
      if (!c) throw AppError.notFound('CLOSURE_NOT_FOUND', 'اليوم ده مش متسجل مقفول.');
      await db.branchClosure.delete({ where: { id } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'booking.closure.delete', entityType: 'Branch', entityId: branchId, metadata: { date: dayOf(c.date) }, meta }, db);
      return { ok: true };
    });
  }
}

async function branchOf(db: TenantClient, id: string) {
  const b = await db.branch.findUnique({ where: { id }, select: { id: true } });
  if (!b) throw AppError.notFound('BRANCH_NOT_FOUND', 'الفرع مش موجود.');
}
