import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { AppError } from '../common/app-error.js';
import { money } from '../common/money.js';
import type { TenantClient } from '../database/tenant-db.service.js';
import type { EntitlementService } from '../entitlements/entitlements.service.js';
import type { Resource } from '../booking/capacity.js';
import { type ItemRef, priceItems } from '../orders/pricing.js';

export const PlaceQuery = z
  .object({ branchId: z.uuid().optional(), zoneId: z.uuid().optional() })
  .refine((q) => !!q.branchId !== !!q.zoneId, 'اختار فرع أو منطقة');

export const Items = z
  .array(z.union([z.object({ testId: z.uuid() }).strict(), z.object({ packageId: z.uuid() }).strict()]))
  .min(1, 'اختار تحليل واحد على الأقل')
  .max(30)
  .transform((xs) => xs.map((x): ItemRef => ('testId' in x ? { testId: x.testId } : { packageId: x.packageId })));

export interface Place {
  resource: Resource;
  branchId: string;
  travelFee: string;
}

/**
 * Where a patient may book online: an active branch, or an active home-collection zone (only when the lab's
 * plan has home collection) whose branch is active. Anything else reads as "not found".
 */
export async function placeOf(db: TenantClient, tenantId: string, q: { branchId?: string; zoneId?: string }, entitlements: EntitlementService): Promise<Place> {
  if (q.branchId) {
    const b = await db.branch.findFirst({ where: { id: q.branchId, isActive: true }, select: { id: true } });
    if (!b) throw AppError.badRequest('BRANCH_INVALID', 'الفرع مش موجود.');
    return { resource: { kind: 'branch', id: b.id }, branchId: b.id, travelFee: '0.00' };
  }
  await entitlements.assertFeature(tenantId, 'module.home_collection');
  const z = await db.coverageZone.findFirst({ where: { id: q.zoneId, isActive: true, branch: { isActive: true } }, select: { id: true, branchId: true, travelFee: true } });
  if (!z) throw AppError.badRequest('ZONE_INVALID', 'المنطقة مش موجودة.');
  return { resource: { kind: 'zone', id: z.id }, branchId: z.branchId, travelFee: money(z.travelFee.toString()) };
}

/**
 * The price the patient sees, worked out on the server from the catalog as it is now. Only tests and
 * packages the lab offers online can be booked. The order made later at the lab is priced again.
 */
export async function quoteFor(db: TenantClient, place: Place, items: ItemRef[]) {
  const testIds = items.flatMap((i) => (i.testId ? [i.testId] : []));
  const packageIds = items.flatMap((i) => (i.packageId ? [i.packageId] : []));
  const [t, p] = await Promise.all([
    db.test.count({ where: { id: { in: testIds }, isOrderableOnline: true } }),
    db.testPackage.count({ where: { id: { in: packageIds }, isOrderableOnline: true } }),
  ]);
  if (t !== new Set(testIds).size || p !== new Set(packageIds).size) throw AppError.badRequest('ITEM_NOT_ONLINE', 'فيه تحليل مش متاح للحجز أونلاين. اسأل المعمل.');
  const { lines, subtotal } = await priceItems(db, place.branchId, items);
  return {
    lines: lines.map((l) => ({ kind: l.kind, testId: l.testId, packageId: l.packageId, nameAr: l.nameAr, nameEn: l.nameEn, price: l.unitPrice, tests: l.children.map((c) => c.nameAr) })),
    subtotal,
    travelFee: place.travelFee,
    total: money(new Decimal(subtotal).plus(place.travelFee)),
  };
}
