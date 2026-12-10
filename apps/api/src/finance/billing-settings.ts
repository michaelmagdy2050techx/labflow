import { Decimal } from 'decimal.js';
import type { TenantClient } from '../database/tenant-db.service.js';

export const DISCOUNT_LIMIT_KEY = 'billing.discountLimitPercent';

/**
 * Largest discount (percent of the order) staff may give without `catalog.discounts`. Each lab sets its own;
 * until it does, the limit is 0: only people with `catalog.discounts` can give a discount.
 */
export async function discountLimit(db: TenantClient): Promise<Decimal> {
  const s = await db.tenantSetting.findFirst({ where: { key: DISCOUNT_LIMIT_KEY }, select: { value: true } });
  const v = typeof s?.value === 'string' || typeof s?.value === 'number' ? new Decimal(s.value) : new Decimal(0);
  return Decimal.min(Decimal.max(v, 0), 100);
}
