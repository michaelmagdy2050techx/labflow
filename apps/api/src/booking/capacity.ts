import { AppError } from '../common/app-error.js';
import type { TenantClient } from '../database/tenant-db.service.js';
import { hhmm, labInstant, minutesOf, weekdayOf } from './clock.js';

export type Resource = { kind: 'branch'; id: string } | { kind: 'zone'; id: string };
export const keyOf = (r: Resource | { kind: 'collector'; id: string }) => `${r.kind}:${r.id}`;

export interface Slot {
  time: string;
  start: Date;
  end: Date;
  capacity: number;
  booked: number;
  left: number;
}
export interface DaySchedule {
  date: string;
  open: boolean;
  reason: string | null;
  slotMinutes: number;
  slots: Slot[];
}

const closed = (date: string, reason: string): DaySchedule => ({ date, open: false, reason, slotMinutes: 0, slots: [] });

/**
 * Bookable slots of a branch (visits to the branch) or a coverage zone (home collection) on a day, with how many
 * are already taken. Hours, slot length and capacity per slot are the lab's own settings; a branch closure
 * also closes that branch's zones.
 */
export async function scheduleOf(db: TenantClient, r: Resource, date: string, timeZone: string): Promise<DaySchedule> {
  const weekday = weekdayOf(date);
  let branchId: string;
  let window: { opensAt: string; closesAt: string } | null;
  let slotMinutes: number;
  let capacity: number;
  if (r.kind === 'branch') {
    const b = await db.branch.findUnique({ where: { id: r.id }, select: { isActive: true } });
    if (!b) throw AppError.badRequest('BRANCH_INVALID', 'الفرع مش موجود.');
    if (!b.isActive) return closed(date, 'الفرع موقوف.');
    const h = await db.branchWorkingHours.findFirst({ where: { branchId: r.id, weekday } });
    branchId = r.id;
    window = h;
    slotMinutes = h?.slotMinutes ?? 0;
    capacity = h?.capacityPerSlot ?? 0;
  } else {
    const z = await db.coverageZone.findUnique({ where: { id: r.id }, select: { isActive: true, branchId: true, slotMinutes: true, capacityPerSlot: true } });
    if (!z) throw AppError.badRequest('ZONE_INVALID', 'المنطقة مش موجودة.');
    if (!z.isActive) return closed(date, 'المنطقة دي متوقفة.');
    window = await db.zoneWorkingHours.findFirst({ where: { zoneId: r.id, weekday } });
    branchId = z.branchId;
    slotMinutes = z.slotMinutes;
    capacity = z.capacityPerSlot;
  }
  if (!window) return closed(date, 'مفيش مواعيد في اليوم ده.');
  const closure = await db.branchClosure.findFirst({ where: { branchId, date: new Date(`${date}T00:00:00Z`) }, select: { reasonAr: true } });
  if (closure) return closed(date, closure.reasonAr ? `الفرع مقفول: ${closure.reasonAr}` : 'الفرع مقفول اليوم ده.');

  const starts: { time: string; start: Date; end: Date }[] = [];
  for (let m = minutesOf(window.opensAt); m + slotMinutes <= minutesOf(window.closesAt); m += slotMinutes) {
    starts.push({ time: hhmm(m), start: labInstant(date, hhmm(m), timeZone), end: labInstant(date, hhmm(m + slotMinutes), timeZone) });
  }
  const used = starts.length
    ? await db.capacityUsage.findMany({ where: { resourceKey: keyOf(r), slotStart: { in: starts.map((s) => s.start) } }, select: { slotStart: true, booked: true } })
    : [];
  const bookedAt = new Map(used.map((u) => [u.slotStart.getTime(), u.booked]));
  return {
    date,
    open: true,
    reason: null,
    slotMinutes,
    slots: starts.map((s) => {
      const booked = bookedAt.get(s.start.getTime()) ?? 0;
      return { ...s, capacity, booked, left: Math.max(0, capacity - booked) };
    }),
  };
}

/** The slot starting at `time`, refusing times that are not on the schedule, in the past, or full. */
export async function slotAt(db: TenantClient, r: Resource, date: string, time: string, timeZone: string): Promise<Slot> {
  const day = await scheduleOf(db, r, date, timeZone);
  if (!day.open) throw AppError.conflict('DAY_CLOSED', day.reason ?? 'اليوم ده مقفول.');
  const slot = day.slots.find((s) => s.time === time);
  if (!slot) throw AppError.badRequest('SLOT_INVALID', 'الميعاد ده مش من المواعيد المتاحة.');
  if (slot.start.getTime() < Date.now()) throw AppError.conflict('SLOT_PAST', 'الميعاد ده فات.');
  return slot;
}

/**
 * Takes one place in a slot. A single statement increments the counter only while it is below capacity, so two
 * people booking the last place at the same moment cannot both get it.
 */
export async function reserve(db: TenantClient, tenantId: string, key: string, slotStart: Date, capacity: number, full = 'الميعاد ده اتحجز بالكامل. اختار ميعاد تاني.') {
  if (capacity < 1) throw AppError.conflict('SLOT_FULL', full);
  const rows = await db.$queryRaw<{ booked: number }[]>`
    INSERT INTO "CapacityUsage" ("tenantId", "resourceKey", "slotStart", "booked")
    VALUES (${tenantId}::uuid, ${key}, (${slotStart.toISOString()}::timestamptz AT TIME ZONE 'UTC'), 1)
    ON CONFLICT ("tenantId", "resourceKey", "slotStart") DO UPDATE SET "booked" = "CapacityUsage"."booked" + 1
    WHERE "CapacityUsage"."booked" < ${capacity}
    RETURNING "booked"`;
  if (!rows.length) throw AppError.conflict('SLOT_FULL', full);
}

/** Gives a place back (cancel, reschedule, reassign). */
export async function release(db: TenantClient, key: string, slotStart: Date) {
  await db.$executeRaw`
    UPDATE "CapacityUsage" SET "booked" = "booked" - 1
    WHERE "resourceKey" = ${key} AND "slotStart" = (${slotStart.toISOString()}::timestamptz AT TIME ZONE 'UTC') AND "booked" > 0`;
}
