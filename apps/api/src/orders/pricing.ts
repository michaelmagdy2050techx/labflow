import { Decimal } from 'decimal.js';
import { AppError } from '../common/app-error.js';
import { money } from '../common/money.js';
import type { TenantClient } from '../database/tenant-db.service.js';

export interface PricedTest {
  testId: string;
  nameAr: string;
  nameEn: string;
}
export interface PricedLine {
  kind: 'TEST' | 'PACKAGE';
  testId: string | null;
  packageId: string | null;
  nameAr: string;
  nameEn: string;
  unitPrice: string;
  /** tests a package brings, recorded as child items at no extra charge */
  children: PricedTest[];
}

export type ItemRef = { testId: string; packageId?: undefined } | { packageId: string; testId?: undefined };

/**
 * Prices what reception asked for, from the catalog as it is now, for one branch: the branch's own price
 * when it has one, otherwise the general price. Never trusts a price sent by the browser.
 */
export async function priceItems(db: TenantClient, branchId: string, items: ItemRef[]): Promise<{ lines: PricedLine[]; subtotal: string }> {
  const testIds = items.flatMap((i) => (i.testId ? [i.testId] : []));
  const packageIds = items.flatMap((i) => (i.packageId ? [i.packageId] : []));
  if (new Set(testIds).size !== testIds.length || new Set(packageIds).size !== packageIds.length) {
    throw AppError.badRequest('DUPLICATE_ITEM', 'نفس التحليل أو الباقة متكرر في الطلب.');
  }
  const testSelect = {
    id: true, nameAr: true, nameEn: true, price: true, isActive: true,
    testBranchAvailabilities: { where: { branchId }, select: { isAvailable: true, priceOverride: true } },
  } as const;
  const tests = await db.test.findMany({ where: { id: { in: testIds } }, select: testSelect });
  const packages = await db.testPackage.findMany({
    where: { id: { in: packageIds } },
    select: { id: true, nameAr: true, nameEn: true, price: true, isActive: true, testPackageItems: { orderBy: { sortOrder: 'asc' }, select: { test: { select: testSelect } } } },
  });
  const byTest = new Map(tests.map((t) => [t.id, t]));
  const byPkg = new Map(packages.map((p) => [p.id, p]));
  const offered = (t: (typeof tests)[number]) => t.isActive && t.testBranchAvailabilities[0]?.isAvailable !== false;

  const seen = new Map<string, string>();
  const claim = (testId: string, name: string) => {
    if (seen.has(testId)) throw AppError.badRequest('DUPLICATE_TEST', `تحليل ${name} متكرر (لوحده وفي باقة، أو في باقتين).`, { testId });
    seen.set(testId, name);
  };

  const lines: PricedLine[] = [];
  for (const i of items) {
    if (i.testId) {
      const t = byTest.get(i.testId);
      if (!t) throw AppError.badRequest('ITEM_INVALID', 'فيه تحليل مش موجود في الدليل.', { testId: i.testId });
      if (!offered(t)) throw AppError.badRequest('TEST_NOT_AVAILABLE', `تحليل ${t.nameAr} مش متاح في الفرع ده دلوقتي.`, { testId: t.id });
      claim(t.id, t.nameAr);
      const price = t.testBranchAvailabilities[0]?.priceOverride ?? t.price;
      lines.push({ kind: 'TEST', testId: t.id, packageId: null, nameAr: t.nameAr, nameEn: t.nameEn, unitPrice: money(price.toString()), children: [] });
    } else {
      const p = byPkg.get(i.packageId!);
      if (!p) throw AppError.badRequest('ITEM_INVALID', 'فيه باقة مش موجودة.', { packageId: i.packageId });
      const off = p.testPackageItems.find(({ test }) => !offered(test));
      if (!p.isActive || off) {
        throw AppError.badRequest('PACKAGE_NOT_AVAILABLE', off ? `باقة ${p.nameAr} فيها تحليل ${off.test.nameAr} مش متاح في الفرع ده.` : `باقة ${p.nameAr} موقوفة.`, { packageId: p.id });
      }
      for (const { test } of p.testPackageItems) claim(test.id, test.nameAr);
      lines.push({
        kind: 'PACKAGE', testId: null, packageId: p.id, nameAr: p.nameAr, nameEn: p.nameEn, unitPrice: money(p.price.toString()),
        children: p.testPackageItems.map(({ test }) => ({ testId: test.id, nameAr: test.nameAr, nameEn: test.nameEn })),
      });
    }
  }
  const subtotal = money(lines.reduce((s, l) => s.plus(l.unitPrice), new Decimal(0)));
  return { lines, subtotal };
}

/** A manual discount (any staff reason): exact cents, spread over every line. Refused when it is more than the order. */
export function applyDiscount(lines: PricedLine[], subtotal: string, d: { type: 'PERCENT' | 'FIXED'; value: string } | undefined): { total: string; perLine: string[]; percent: Decimal } {
  const sub = new Decimal(subtotal);
  if (!d || sub.isZero()) return { total: '0.00', perLine: lines.map(() => '0.00'), percent: new Decimal(0) };
  if (d.type === 'PERCENT' && new Decimal(d.value).gt(100)) throw AppError.badRequest('DISCOUNT_INVALID', 'نسبة الخصم أكبر من 100%.');
  const amount = d.type === 'PERCENT' ? sub.mul(d.value).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : new Decimal(d.value);
  if (amount.gt(sub)) throw AppError.badRequest('DISCOUNT_INVALID', 'الخصم أكبر من قيمة الطلب.');
  return { total: money(amount), perLine: spread(lines, amount, lines.map(() => true)), percent: amount.div(sub).mul(100) };
}

export interface DiscountTerms {
  type: 'PERCENT' | 'FIXED';
  value: string;
  /** most a percentage may take off */
  maxAmount: string | null;
  /** null: every line; otherwise only these tests (ordered alone) and packages */
  targets: { testIds: Set<string>; packageIds: Set<string> } | null;
}

/**
 * A ready-made discount: taken only off the lines it covers, a percentage capped at `maxAmount`, a fixed amount
 * capped at what those lines cost. `eligible` is what the covered lines add up to (0 when none is in the order).
 */
export function ruleDiscount(lines: PricedLine[], t: DiscountTerms): { total: string; perLine: string[]; eligible: string } {
  const covered = lines.map((l) => !t.targets || (l.testId !== null && t.targets.testIds.has(l.testId)) || (l.packageId !== null && t.targets.packageIds.has(l.packageId)));
  const base = lines.reduce((s, l, i) => (covered[i] ? s.plus(l.unitPrice) : s), new Decimal(0));
  let amount = t.type === 'PERCENT' ? base.mul(t.value).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : new Decimal(t.value);
  if (t.type === 'PERCENT' && t.maxAmount !== null) amount = Decimal.min(amount, t.maxAmount);
  amount = Decimal.min(amount, base);
  return { total: money(amount), perLine: spread(lines, amount, covered), eligible: money(base) };
}

/**
 * Splits an amount over the covered lines in proportion to their prices: shares rounded down to the cent, then the
 * leftover cents one by one to the dearest lines that still have room. Never more than a line's price.
 */
function spread(lines: PricedLine[], amount: Decimal, covered: boolean[]): string[] {
  const base = lines.reduce((s, l, i) => (covered[i] ? s.plus(l.unitPrice) : s), new Decimal(0));
  if (amount.lte(0) || base.isZero()) return lines.map(() => '0.00');
  if (amount.gt(base)) throw new Error('discount larger than the lines it covers');
  const shares = lines.map((l, i) => (covered[i] ? amount.mul(l.unitPrice).div(base).toDecimalPlaces(2, Decimal.ROUND_DOWN) : new Decimal(0)));
  let left = amount.minus(shares.reduce((a, b) => a.plus(b), new Decimal(0)));
  const cent = new Decimal('0.01');
  const order = lines
    .map((_, i) => i)
    .filter((i) => covered[i])
    .sort((a, b) => new Decimal(lines[b]!.unitPrice).cmp(lines[a]!.unitPrice));
  while (left.gt(0)) {
    for (const i of order) {
      if (left.lte(0)) break;
      if (shares[i]!.plus(cent).lte(lines[i]!.unitPrice)) {
        shares[i] = shares[i]!.plus(cent);
        left = left.minus(cent);
      }
    }
  }
  return shares.map((x) => money(x));
}
