import type { TenantClient } from '../database/tenant-db.service.js';
import type { ActorType, HomeVisitStatus } from '../generated/prisma/client.js';
import { keyOf, release, reserve } from './capacity.js';
import { labInstant, labWall } from './clock.js';

/** One line of a home visit's timeline. */
export async function addEvent(
  db: TenantClient,
  tenantId: string,
  homeVisitId: string,
  status: HomeVisitStatus,
  actorId: string,
  extra: { note?: string | null; latitude?: string | null; longitude?: string | null; actorType?: ActorType } = {},
) {
  await db.homeVisitEvent.create({
    data: { tenantId, homeVisitId, status, actorType: extra.actorType ?? 'STAFF', actorId, note: extra.note ?? null, latitude: extra.latitude ?? null, longitude: extra.longitude ?? null },
  });
}

/** A collector's working day is a counter keyed on the start of that day in the lab's time zone. */
const dayStart = (at: Date, timeZone: string) => labInstant(labWall(at, timeZone).date, '00:00', timeZone);

/** Takes one of the collector's visits for that day; refuses once they reach their daily maximum. */
export async function assign(db: TenantClient, tenantId: string, collectorId: string, max: number, at: Date, timeZone: string) {
  await reserve(db, tenantId, keyOf({ kind: 'collector', id: collectorId }), dayStart(at, timeZone), max, 'المندوب ده وصل لأقصى عدد زيارات في اليوم ده.');
}

export async function unassign(db: TenantClient, collectorId: string, at: Date, timeZone: string) {
  await release(db, keyOf({ kind: 'collector', id: collectorId }), dayStart(at, timeZone));
}
