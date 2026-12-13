import type { TenantClient } from '../database/tenant-db.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { type Access, branchesWith } from '../rbac/rbac.service.js';
import { dec } from './result-shape.js';

/** Results the patient was given: released, or amended after release (the current value is what the report shows). */
const GIVEN = ['RELEASED', 'AMENDED'] as const;

const pointSelect = {
  id: true, orderId: true, testId: true, valueNumeric: true, valueText: true, unit: true, flag: true, refLow: true, refHigh: true, refText: true,
  option: { select: { valueAr: true } },
  specimen: { select: { collectedAt: true } },
  order: { select: { orderNo: true, createdAt: true } },
  test: { select: { id: true, code: true, nameAr: true, nameEn: true, decimals: true, defaultUnit: true } },
} as const satisfies Prisma.ResultSelect;
type PointRow = Prisma.ResultGetPayload<{ select: typeof pointSelect }>;

/** When the sample was taken; orders without a collection time fall back to when the order was made. */
const takenAt = (r: PointRow) => r.specimen?.collectedAt ?? r.order.createdAt;

const point = (r: PointRow) => ({
  resultId: r.id,
  orderId: r.orderId,
  orderNo: r.order.orderNo,
  at: takenAt(r),
  value: r.valueNumeric !== null ? dec(r.valueNumeric, r.test.decimals)! : (r.option?.valueAr ?? r.valueText ?? ''),
  numeric: r.valueNumeric !== null,
  unit: r.unit,
  flag: r.flag,
  refLow: dec(r.refLow),
  refHigh: dec(r.refHigh),
  refText: r.refText,
});

/**
 * Results a staff member may read: orders of their branches, or orders whose samples their branches received
 * (the same rule as opening an order's results).
 */
export function readableResults(a: Access): Prisma.ResultWhereInput {
  const scope = branchesWith(a, 'results.read');
  if (scope === 'all') return {};
  return { order: { OR: [{ branchId: { in: scope } }, { specimens: { some: { receivedAtBranchId: { in: scope } } } }] } };
}

/**
 * Every value a patient was given, one series per test and unit (a unit change starts a new series, since the
 * numbers are not comparable), oldest first. Series with the most recent value come first.
 */
export async function patientTrends(db: TenantClient, patientId: string, scope: Prisma.ResultWhereInput = {}, testId?: string) {
  const rows = await db.result.findMany({
    where: { AND: [{ patientId, status: { in: [...GIVEN] }, ...(testId ? { testId } : {}) }, scope] },
    orderBy: { createdAt: 'desc' },
    take: 2000,
    select: pointSelect,
  });
  const series = new Map<string, { test: { id: string; code: string; nameAr: string; nameEn: string }; unit: string | null; points: ReturnType<typeof point>[] }>();
  for (const r of rows) {
    const key = `${r.testId}|${r.unit ?? ''}`;
    let s = series.get(key);
    if (!s) series.set(key, (s = { test: { id: r.test.id, code: r.test.code, nameAr: r.test.nameAr, nameEn: r.test.nameEn }, unit: r.unit, points: [] }));
    s.points.push(point(r));
  }
  const out = [...series.values()].map((s) => {
    const points = s.points.sort((x, y) => x.at.getTime() - y.at.getTime() || x.orderNo.localeCompare(y.orderNo));
    return { ...s, numeric: points.every((p) => p.numeric), points };
  });
  return out.sort((x, y) => y.points.at(-1)!.at.getTime() - x.points.at(-1)!.at.getTime() || x.test.nameAr.localeCompare(y.test.nameAr, 'ar'));
}

export type Previous = ReturnType<typeof point> | null;

/**
 * For each test of an order, the value the patient was last given for it in an earlier order (by when the orders
 * were made), among results the reader may see. `elsewhere` lists tests whose only earlier value is in an order the
 * reader may not open, so the screen can say one exists without showing it.
 */
export async function previousValues(db: TenantClient, order: { id: string; patientId: string; createdAt: Date }, testIds: string[], scope: Prisma.ResultWhereInput) {
  const found = new Map<string, Previous>();
  if (testIds.length === 0) return { found, elsewhere: new Set<string>() };
  const earlier: Prisma.ResultWhereInput = { patientId: order.patientId, testId: { in: testIds }, status: { in: [...GIVEN] }, orderId: { not: order.id }, order: { createdAt: { lt: order.createdAt } } };
  const rows = await db.result.findMany({
    where: { AND: [earlier, scope] },
    orderBy: [{ order: { createdAt: 'desc' } }, { createdAt: 'desc' }],
    distinct: ['testId'],
    select: pointSelect,
  });
  for (const r of rows) found.set(r.testId, point(r));
  const missing = testIds.filter((x) => !found.has(x));
  const elsewhere = new Set<string>();
  if (missing.length && Object.keys(scope).length) {
    const hidden = await db.result.findMany({ where: { ...earlier, testId: { in: missing } }, distinct: ['testId'], select: { testId: true } });
    for (const h of hidden) elsewhere.add(h.testId);
  }
  return { found, elsewhere };
}
