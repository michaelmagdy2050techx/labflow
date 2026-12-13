import type { HomeVisitStatus } from '../generated/prisma/client.js';
import type { TenantClient } from '../database/tenant-db.service.js';
import { labWall } from './clock.js';

/** A position older than this is not shown as "where the collector is now". */
export const FRESH_MS = 15 * 60_000;
/** Phones report at most this often; extra reports are acknowledged and dropped. */
export const MIN_PING_MS = 15_000;

/** Statuses during which the collector's phone may report where it is. */
export const SHARING: HomeVisitStatus[] = ['EN_ROUTE'];
/** Statuses still to come for the patient: a visit is late when one of these is still current after its window. */
const BEFORE_ARRIVAL: HomeVisitStatus[] = ['REQUESTED', 'ASSIGNED', 'ACCEPTED', 'EN_ROUTE'];

/** Straight-line distance in km between two points (haversine). Not a road distance: no routing provider is connected. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

type Num = { toString(): string } | null;
export interface TrackSource {
  status: HomeVisitStatus;
  latitude: Num;
  longitude: Num;
  trackLatitude: Num;
  trackLongitude: Num;
  trackedAt: Date | null;
}

/**
 * Where the visit stands now: late or not, and, while the collector is on the way and their phone shared a
 * recent position, how far they are from the patient's pin (when the address has one).
 */
export function liveState(hv: TrackSource, scheduledEnd: Date, now = new Date()) {
  const late = BEFORE_ARRIVAL.includes(hv.status) && now.getTime() > scheduledEnd.getTime();
  const fresh = SHARING.includes(hv.status) && hv.trackedAt && hv.trackLatitude && hv.trackLongitude && now.getTime() - hv.trackedAt.getTime() <= FRESH_MS;
  if (!fresh) return { late, position: null };
  const here = { lat: Number(hv.trackLatitude!.toString()), lng: Number(hv.trackLongitude!.toString()) };
  const dest = hv.latitude && hv.longitude ? { lat: Number(hv.latitude.toString()), lng: Number(hv.longitude.toString()) } : null;
  return {
    late,
    position: {
      latitude: hv.trackLatitude!.toString(),
      longitude: hv.trackLongitude!.toString(),
      at: hv.trackedAt!,
      distanceKm: dest ? Math.round(distanceKm(here, dest) * 10) / 10 : null,
    },
  };
}

/** Clears the shared position: once the collector arrives, or the visit ends any other way. */
export const stopSharing = { trackLatitude: null, trackLongitude: null, trackedAt: null } as const;

export const trackSelect = {
  id: true, visitNo: true, status: true, latitude: true, longitude: true, trackLatitude: true, trackLongitude: true, trackedAt: true,
  assignedAt: true, acceptedAt: true, arrivedAt: true, collectedAt: true, deliveredAt: true,
  collector: { select: { user: { select: { fullNameAr: true } } } },
  appointment: { select: { scheduledStart: true, scheduledEnd: true, branch: { select: { nameAr: true, phone: true } } } },
} as const;

/**
 * What the patient sees: the steps with their times, the collector's first name, and while on the way how far
 * away they are, rounded. Never the collector's exact position, phone or full name, the address, or a reason.
 */
export async function patientTrack(db: TenantClient, homeVisitId: string, timeZone: string, now = new Date()) {
  const hv = await db.homeVisit.findUniqueOrThrow({ where: { id: homeVisitId }, select: trackSelect });
  const events = await db.homeVisitEvent.findMany({ where: { homeVisitId, status: 'EN_ROUTE' }, orderBy: { at: 'desc' }, take: 1, select: { at: true } });
  const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true } });
  const live = liveState(hv, hv.appointment.scheduledEnd, now);
  const firstName = hv.collector?.user.fullNameAr.trim().split(/\s+/)[0] ?? null;
  return {
    lab: lab.nameAr,
    branch: hv.appointment.branch,
    visitNo: hv.visitNo,
    ...labWall(hv.appointment.scheduledStart, timeZone),
    endTime: labWall(hv.appointment.scheduledEnd, timeZone).time,
    status: hv.status,
    collector: ['ASSIGNED', 'ACCEPTED', 'EN_ROUTE', 'ARRIVED', 'COLLECTED'].includes(hv.status) ? firstName : null,
    steps: {
      assignedAt: hv.assignedAt, acceptedAt: hv.acceptedAt, enRouteAt: events[0]?.at ?? null, arrivedAt: hv.arrivedAt, collectedAt: hv.collectedAt, deliveredAt: hv.deliveredAt,
    },
    late: live.late,
    // a rounded distance and when it was measured; to the nearest half km so it does not pin anyone down
    away: live.position ? { km: live.position.distanceKm === null ? null : Math.max(0.5, Math.round(live.position.distanceKm * 2) / 2), at: live.position.at } : null,
  };
}
