import { z } from 'zod';
import type { TenantClient } from '../database/tenant-db.service.js';

/** How many people one portal account can hold (the patient's own additions and records the lab linked). */
export const MAX_PEOPLE = 10;

/** Relations a portal account can hold a person under. */
export const Relation = z.enum(['SELF', 'SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'OTHER']);

/** The records an account may see: active links to records that are still active. */
export async function linkedIds(db: TenantClient, accountId: string): Promise<string[]> {
  const rows = await db.familyLink.findMany({ where: { accountId, isActive: true, patient: { isActive: true, anonymizedAt: null } }, select: { patientId: true } });
  return rows.map((r) => r.patientId);
}

/**
 * Files a request for each record the lab holds under this email that the account does not hold yet. Signing in
 * proves the person reads that inbox, but an email can be shared or typed wrong at the desk, so staff confirm who
 * each record belongs to before it shows in the portal. A record is asked for once per account: one the lab
 * rejected or unlinked is not asked for again on the next sign-in.
 */
export async function requestKnownRecords(db: TenantClient, tenantId: string, accountId: string, email: string): Promise<number> {
  // lower(email) is indexed; the tenant condition repeats what row-level security already enforces
  const found = await db.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Patient"
    WHERE "tenantId" = ${tenantId}::uuid AND lower("email") = ${email} AND "isActive" AND "anonymizedAt" IS NULL`;
  if (!found.length) return 0;
  const held = await db.familyLink.findMany({ where: { accountId, patientId: { in: found.map((f) => f.id) } }, select: { patientId: true } });
  const fresh = found.filter((f) => !held.some((h) => h.patientId === f.id));
  if (!fresh.length) return 0;
  const r = await db.portalLinkRequest.createMany({ data: fresh.map((f) => ({ tenantId, accountId, patientId: f.id })), skipDuplicates: true });
  return r.count;
}

/** What the signed-in patient sees about their account. Waiting requests show as a flag only, never as names. */
export async function profile(db: TenantClient, accountId: string, email: string) {
  // one after the other: both run on the same transaction connection
  const links = await db.familyLink.findMany({
    where: { accountId, isActive: true, patient: { isActive: true, anonymizedAt: null } },
    orderBy: { createdAt: 'asc' },
    select: { relation: true, patient: { select: { id: true, fullNameAr: true, sex: true, birthDate: true, phone: true, addressText: true } } },
  });
  const waiting = await db.portalLinkRequest.count({ where: { accountId, status: 'PENDING', patient: { isActive: true, anonymizedAt: null } } });
  return {
    email,
    people: links.map(({ relation, patient: x }) => ({ ...x, birthDate: x.birthDate?.toISOString().slice(0, 10) ?? null, relation })),
    waitingForLab: waiting > 0,
  };
}
