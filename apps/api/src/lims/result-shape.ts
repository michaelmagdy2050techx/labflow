import { Decimal } from 'decimal.js';
import type { ResultGetPayload } from '../generated/prisma/models/Result.js';

export const person = { select: { id: true, fullNameAr: true } } as const;
export const resultSelect = {
  id: true, orderId: true, status: true, valueNumeric: true, valueText: true, optionId: true, unit: true, refLow: true, refHigh: true, refText: true, flag: true,
  isCritical: true, criticalNotifiedAt: true, criticalNotifiedTo: true, comment: true, currentVersion: true, enteredAt: true, releasedAt: true, source: true,
  enteredBy: person, criticalNotifiedBy: person,
  option: { select: { id: true, valueAr: true, valueEn: true } },
  specimen: { select: { id: true, barcode: true, status: true, receivedAtBranchId: true, collectedAt: true } },
  test: {
    select: {
      id: true, code: true, nameAr: true, nameEn: true, resultType: true, decimals: true, defaultUnit: true, calculationFormula: true,
      category: { select: { id: true, nameAr: true, nameEn: true, sortOrder: true } },
      testOptions: { orderBy: { sortOrder: 'asc' as const }, select: { id: true, valueAr: true, valueEn: true, isAbnormal: true } },
    },
  },
  resultApprovals: { orderBy: { at: 'desc' as const }, take: 1, select: { stage: true, decision: true, comment: true, version: true, at: true, actor: person } },
} as const;

export const dec = (v: { toString(): string } | null, places?: number) => (v == null ? null : places === undefined ? new Decimal(v.toString()).toString() : new Decimal(v.toString()).toFixed(places));

export type ResultRow = ResultGetPayload<{ select: typeof resultSelect }>;

/** Report order: by category (the lab's sort order), then test name. */
export function sortResults<T extends { test: { nameEn: string; category: { sortOrder: number; nameEn: string } | null } }>(rows: T[]): T[] {
  return [...rows].sort(
    (x, y) =>
      (x.test.category?.sortOrder ?? 1e9) - (y.test.category?.sortOrder ?? 1e9) ||
      (x.test.category?.nameEn ?? '').localeCompare(y.test.category?.nameEn ?? '') ||
      x.test.nameEn.localeCompare(y.test.nameEn),
  );
}

export function resultOut(r: ResultRow) {
  const { test, resultApprovals, valueNumeric, refLow, refHigh, option, ...rest } = r;
  const last = resultApprovals[0];
  return {
    ...rest,
    value: valueNumeric !== null ? dec(valueNumeric, test.decimals) : (option?.valueAr ?? r.valueText),
    valueNumeric: dec(valueNumeric, test.decimals),
    option,
    refLow: dec(refLow),
    refHigh: dec(refHigh),
    test: { ...test, category: test.category ? { id: test.category.id, nameAr: test.category.nameAr, nameEn: test.category.nameEn } : null },
    /** sent back at review or approval for this very version: the technician should look again */
    returned: last && last.decision === 'RETURNED' && last.version === r.currentVersion && r.status === 'ENTERED' ? { by: last.actor.fullNameAr, comment: last.comment, at: last.at, stage: last.stage } : null,
    lastDecision: last ?? null,
  };
}
