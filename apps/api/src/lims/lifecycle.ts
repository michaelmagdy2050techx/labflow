import { Decimal } from 'decimal.js';
import { nextSequence } from '../common/sequence.js';
import type { TenantClient } from '../database/tenant-db.service.js';
import { periodOf } from '../finance/numbering.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { evaluate, FormulaError } from './formula.js';
import { ageInDays, isCriticalFlag, numericFlag, pickRange, rangeText } from './reference.js';

type SpecimenStatus = 'PENDING_COLLECTION' | 'COLLECTED' | 'IN_TRANSIT' | 'RECEIVED' | 'REJECTED' | 'IN_PROCESS' | 'STORED' | 'SENT_OUT' | 'DISPOSED';
type EventType = 'LABEL_PRINTED' | 'COLLECTED' | 'RECEIVED' | 'REJECTED' | 'RECOLLECTION_REQUESTED';

/** Specimens that have reached the lab bench and can carry results. */
export const AT_LAB: SpecimenStatus[] = ['RECEIVED', 'IN_PROCESS', 'STORED'];

/** Digits only, so any scanner reads it: yymm + a per-lab monthly counter, e.g. 2612000017. */
export async function newBarcode(db: TenantClient, tenantId: string, timeZone: string): Promise<string> {
  const { yymm, month } = periodOf(new Date(), timeZone);
  const n = await nextSequence(db, tenantId, 'SPECIMEN', month);
  return `${yymm}${n.toString().padStart(6, '0')}`;
}

export function specimenEvent(
  db: TenantClient,
  tenantId: string,
  e: { specimenId: string; type: EventType; from: SpecimenStatus | null; to: SpecimenStatus | null; actorId: string; branchId?: string | null; note?: string | null },
) {
  return db.specimenEvent.create({
    data: { tenantId, specimenId: e.specimenId, type: e.type, fromStatus: e.from, toStatus: e.to, actorType: 'STAFF', actorId: e.actorId, branchId: e.branchId ?? null, note: e.note ?? null },
  });
}

/**
 * Brings item and order statuses in line with their specimens and results. Test lines: PENDING until the
 * specimen is taken, COLLECTED, IN_PROGRESS once at the lab, RESULTED when approved, RELEASED. A package
 * line follows its slowest test. The order follows its lines; a cancelled order is left alone.
 */
export async function syncOrder(db: TenantClient, orderId: string): Promise<void> {
  const o = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      status: true,
      orderItems: { select: { id: true, parentItemId: true, testId: true, status: true, specimen: { select: { status: true } }, result: { select: { status: true } } } },
    },
  });
  if (o.status === 'CANCELLED') return;
  const rank = { PENDING: 0, COLLECTED: 1, IN_PROGRESS: 2, RESULTED: 3, RELEASED: 4 } as const;
  type S = keyof typeof rank;
  const leaves = o.orderItems.filter((i) => i.testId && i.status !== 'CANCELLED' && !o.orderItems.some((c) => c.parentItemId === i.id));
  const next = new Map<string, S>();
  for (const i of leaves) {
    const r = i.result?.status;
    const sp = i.specimen?.status;
    let s: S = 'PENDING';
    if (r === 'RELEASED' || r === 'AMENDED') s = 'RELEASED';
    else if (r === 'APPROVED') s = 'RESULTED';
    else if ((sp && AT_LAB.includes(sp)) || (!i.specimen && r && r !== 'PENDING')) s = 'IN_PROGRESS';
    else if (sp === 'COLLECTED' || sp === 'IN_TRANSIT') s = 'COLLECTED';
    next.set(i.id, s);
  }
  for (const p of o.orderItems.filter((i) => i.status !== 'CANCELLED' && o.orderItems.some((c) => c.parentItemId === i.id))) {
    const kids = o.orderItems.filter((c) => c.parentItemId === p.id && next.has(c.id)).map((c) => next.get(c.id)!);
    if (kids.length) next.set(p.id, kids.reduce((a, b) => (rank[a] <= rank[b] ? a : b)));
  }
  for (const i of o.orderItems) {
    const s = next.get(i.id);
    if (s && s !== i.status) await db.orderItem.update({ where: { id: i.id }, data: { status: s } });
  }
  const ls = leaves.map((i) => next.get(i.id)!);
  if (!ls.length) return;
  const hasSpecimens = o.orderItems.some((i) => i.specimen);
  const status =
    ls.every((s) => s === 'RELEASED') ? 'RELEASED'
    : ls.some((s) => s === 'RELEASED') ? 'PARTIALLY_RELEASED'
    : ls.some((s) => rank[s] >= rank.IN_PROGRESS) ? 'IN_PROGRESS'
    : ls.every((s) => s === 'COLLECTED') ? 'COLLECTED'
    : hasSpecimens ? 'AWAITING_COLLECTION'
    : 'REGISTERED';
  if (status !== o.status) await db.order.update({ where: { id: orderId }, data: { status } });
}

/** Approved ranges of a test, for picking the one that fits a patient. */
export const approvedRanges = (db: TenantClient, testId: string) =>
  db.testReferenceRange.findMany({
    where: { testId, status: 'APPROVED' },
    select: { id: true, unit: true, sex: true, ageMinDays: true, ageMaxDays: true, low: true, high: true, criticalLow: true, criticalHigh: true, textNormal: true, displayText: true },
  });

/** The patient's sex and age (in days) when the specimen was taken, or now if it has not been taken. */
export async function patientAt(db: TenantClient, orderId: string, specimenId: string | null) {
  const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { patient: { select: { sex: true, birthDate: true } } } });
  const sp = specimenId ? await db.specimen.findUnique({ where: { id: specimenId }, select: { collectedAt: true } }) : null;
  return { sex: o.patient.sex, ageDays: ageInDays(o.patient.birthDate, sp?.collectedAt ?? new Date()) };
}

/**
 * Recomputes the order's calculated tests from the other results. A calculated value follows its inputs:
 * still in the workflow it goes back to ENTERED (to be approved again); once released, a change is an
 * amendment, recorded with the reason given.
 */
export async function recomputeCalculated(db: TenantClient, tenantId: string, orderId: string, actorId: string, reason: string | null): Promise<string[]> {
  const results = await db.result.findMany({
    where: { orderId, status: { not: 'CANCELLED' } },
    select: {
      id: true, status: true, valueNumeric: true, currentVersion: true, specimenId: true, orderItemId: true,
      test: { select: { id: true, code: true, resultType: true, calculationFormula: true, decimals: true, defaultUnit: true } },
    },
  });
  const values = new Map<string, Decimal>();
  for (const r of results) if (r.test.resultType !== 'CALCULATED' && r.valueNumeric !== null) values.set(r.test.code, new Decimal(r.valueNumeric.toString()));
  const changed: string[] = [];
  for (const r of results.filter((x) => x.test.resultType === 'CALCULATED' && x.test.calculationFormula)) {
    let v: Decimal | null;
    try {
      v = evaluate(r.test.calculationFormula!, values);
    } catch (e) {
      if (e instanceof FormulaError) continue; // the catalog refuses bad formulas; never block result entry on one
      throw e;
    }
    const value = v?.toDecimalPlaces(r.test.decimals, Decimal.ROUND_HALF_UP) ?? null;
    const old = r.valueNumeric === null ? null : new Decimal(r.valueNumeric.toString());
    if ((value === null && old === null) || (value && old && value.eq(old))) continue;
    if (value === null && r.status !== 'PENDING' && r.status !== 'ENTERED') continue; // an input was cleared after approval: keep the record
    const who = await patientAt(db, orderId, null);
    const range = pickRange(await approvedRanges(db, r.test.id), who.sex, who.ageDays);
    const flag = value ? numericFlag(value, range) : null;
    const released = r.status === 'RELEASED' || r.status === 'AMENDED';
    const status = value === null ? 'PENDING' : released ? 'AMENDED' : 'ENTERED';
    const version = r.currentVersion + 1;
    await db.result.update({
      where: { id: r.id },
      data: {
        valueNumeric: value?.toString() ?? null, unit: range?.unit ?? r.test.defaultUnit, flag, isCritical: isCriticalFlag(flag),
        referenceRangeId: range?.id ?? null, refLow: range?.low?.toString() ?? null, refHigh: range?.high?.toString() ?? null, refText: rangeText(range),
        status, source: 'CALCULATED', currentVersion: version, enteredAt: new Date(), enteredById: null, measuredAt: new Date(),
        // a new value is a new critical value: whoever was told about the old one has not heard this one
        criticalNotifiedAt: null, criticalNotifiedById: null, criticalNotifiedTo: null, criticalEscalatedAt: null,
      },
    });
    await db.resultVersion.create({
      data: { tenantId, resultId: r.id, version, valueNumeric: value?.toString() ?? null, unit: range?.unit ?? r.test.defaultUnit, flag, statusAtChange: status, reason: released ? reason : null, changedById: actorId },
    });
    changed.push(r.id);
  }
  return changed;
}

/**
 * An order's lab work is visible to staff with the permission in the ordering branch, or in a branch that
 * received one of its specimens (a central lab working for other branches).
 */
export async function canSeeOrder(db: TenantClient, a: Access, permission: string, o: { id: string; branchId: string }): Promise<boolean> {
  if (can(a, permission, o.branchId)) return true;
  const scope = branchesWith(a, permission);
  if (scope === 'all') return true;
  return (await db.specimen.count({ where: { orderId: o.id, receivedAtBranchId: { in: scope } } })) > 0;
}
