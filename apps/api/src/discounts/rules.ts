import { Decimal } from 'decimal.js';
import { AppError } from '../common/app-error.js';
import { money } from '../common/money.js';
import type { TenantClient } from '../database/tenant-db.service.js';
import { labToday } from '../inventory/stock.js';
import { type PricedLine, ruleDiscount } from '../orders/pricing.js';
import { type Access, can } from '../rbac/rbac.service.js';

/** 3 to 32 upper-case letters, digits or dashes, starting with a letter or digit. */
export const CODE_RE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;

/** People type codes: case, spaces and Arabic or Persian digits do not matter. */
export function normalizeCode(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\s+/g, '')
    .toUpperCase();
}

export const ruleSelect = {
  id: true, code: true, nameAr: true, nameEn: true, type: true, value: true, maxAmount: true, minSubtotal: true, maxUses: true,
  oncePerPatient: true, validFrom: true, validTo: true, requiresPermission: true, isActive: true,
  targets: { select: { testId: true, packageId: true } },
} as const;

export const isoDay = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** Orders that count as a use: every order that took the discount, except cancelled ones. */
export const LIVE_USE = { status: { not: 'CANCELLED' as const } };

export interface AppliedRule {
  id: string;
  name: string;
  code: string | null;
}

/**
 * Applies a ready-made discount to priced lines, after checking everything that can stop it: switched off, not started
 * or ended (lab calendar), used up, needs the discounts permission in this branch, order below its minimum, nothing in
 * the order it covers, or already used by this patient. With `lock`, the discount row is locked first so two desks
 * cannot both take its last use.
 */
export async function applyRule(
  db: TenantClient,
  a: Access,
  pick: { id: string } | { code: string },
  o: { branchId: string; patientId: string; lines: PricedLine[]; subtotal: string; lock: boolean },
): Promise<{ total: string; perLine: string[]; rule: AppliedRule }> {
  let id: string;
  if ('code' in pick) {
    const code = normalizeCode(pick.code);
    const found = CODE_RE.test(code) ? await db.discount.findFirst({ where: { code }, select: { id: true } }) : null;
    if (!found) throw AppError.badRequest('DISCOUNT_CODE_INVALID', `مفيش خصم بالكود ${code || 'ده'}. راجع الكود مع المريض.`);
    id = found.id;
  } else {
    id = pick.id;
  }
  if (o.lock) await db.$executeRaw`SELECT 1 FROM "Discount" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const d = await db.discount.findUnique({ where: { id }, select: ruleSelect });
  if (!d) throw AppError.badRequest('DISCOUNT_INVALID', 'الخصم ده مش موجود.');
  const name = `«${d.nameAr}»`;
  if ('id' in pick && d.code) throw AppError.badRequest('DISCOUNT_NEEDS_CODE', `خصم ${name} بكود. اكتب الكود اللي مع المريض.`);
  if (!d.isActive) throw AppError.badRequest('DISCOUNT_INACTIVE', `خصم ${name} موقوف.`);
  const today = await labToday(db);
  const from = isoDay(d.validFrom);
  const to = isoDay(d.validTo);
  if (from && today < from) throw AppError.badRequest('DISCOUNT_NOT_STARTED', `خصم ${name} بيبدأ يوم ${from}.`, { validFrom: from });
  if (to && today > to) throw AppError.badRequest('DISCOUNT_EXPIRED', `خصم ${name} انتهى يوم ${to}.`, { validTo: to });
  if (d.requiresPermission && !can(a, 'catalog.discounts', o.branchId)) {
    throw new AppError(403, 'DISCOUNT_NEEDS_PERMISSION', `خصم ${name} محتاج حد معاه صلاحية الخصومات في الفرع ده.`);
  }
  if (d.maxUses !== null) {
    const used = await db.order.count({ where: { discountId: d.id, ...LIVE_USE } });
    if (used >= d.maxUses) throw AppError.conflict('DISCOUNT_USED_UP', `خصم ${name} اتستخدم كل المرات المسموحة (${d.maxUses}).`, { maxUses: d.maxUses });
  }
  if (d.minSubtotal && new Decimal(o.subtotal).lt(d.minSubtotal.toString())) {
    const min = money(d.minSubtotal.toString());
    throw AppError.badRequest('DISCOUNT_MIN_SUBTOTAL', `خصم ${name} محتاج التحاليل تكون بـ ${min} على الأقل قبل الخصم.`, { minSubtotal: min });
  }
  const r = ruleDiscount(o.lines, {
    type: d.type,
    value: money(d.value.toString()),
    maxAmount: d.maxAmount ? money(d.maxAmount.toString()) : null,
    targets: d.targets.length
      ? { testIds: new Set(d.targets.flatMap((t) => (t.testId ? [t.testId] : []))), packageIds: new Set(d.targets.flatMap((t) => (t.packageId ? [t.packageId] : []))) }
      : null,
  });
  if (new Decimal(r.eligible).isZero()) throw AppError.badRequest('DISCOUNT_NOT_APPLICABLE', `خصم ${name} على تحاليل أو باقات مش في الطلب ده.`);
  if (d.oncePerPatient) {
    const prev = await db.order.findFirst({ where: { discountId: d.id, patientId: o.patientId, ...LIVE_USE }, select: { orderNo: true } });
    if (prev) throw AppError.conflict('DISCOUNT_ALREADY_USED', `المريض ده أخد خصم ${name} قبل كده في الطلب ${prev.orderNo}، والخصم ده مرة واحدة لكل مريض.`, { orderNo: prev.orderNo });
  }
  return { total: r.total, perLine: r.perLine, rule: { id: d.id, name: d.nameAr, code: d.code } };
}
