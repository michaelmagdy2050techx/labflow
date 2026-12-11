import { Decimal } from 'decimal.js';

export interface RangeRow {
  id: string;
  unit: string;
  sex: 'MALE' | 'FEMALE' | null;
  ageMinDays: number | null;
  ageMaxDays: number | null;
  low: { toString(): string } | null;
  high: { toString(): string } | null;
  criticalLow: { toString(): string } | null;
  criticalHigh: { toString(): string } | null;
  textNormal: string | null;
  displayText: string | null;
}

export type Flag = 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL_LOW' | 'CRITICAL_HIGH' | 'ABNORMAL';

/** Whole days between birth and the moment the specimen was taken (null when the birth date is unknown). */
export function ageInDays(birthDate: Date | null, at: Date): number | null {
  if (!birthDate) return null;
  const b = Date.UTC(birthDate.getUTCFullYear(), birthDate.getUTCMonth(), birthDate.getUTCDate());
  const a = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  return Math.floor((a - b) / 86_400_000);
}

/**
 * The approved range that applies to this patient: same sex before "both sexes", and an age band that holds
 * the age (from inclusive, to exclusive). With an unknown age only ranges without an age band apply; with an
 * unknown sex only ranges for both sexes. No match means no flag: nothing is guessed.
 */
export function pickRange<R extends RangeRow>(ranges: R[], sex: 'MALE' | 'FEMALE' | null, ageDays: number | null): R | null {
  const fits = (r: R) =>
    (r.sex === null || r.sex === sex) &&
    (ageDays === null ? r.ageMinDays === null && r.ageMaxDays === null : (r.ageMinDays ?? 0) <= ageDays && ageDays < (r.ageMaxDays ?? Infinity));
  const ok = ranges.filter(fits);
  return ok.find((r) => r.sex !== null) ?? ok[0] ?? null;
}

const d = (v: { toString(): string } | null) => (v == null ? null : new Decimal(v.toString()));

/** Flag of a numeric value against a range: critical limits first, then the normal limits. */
export function numericFlag(value: Decimal, r: RangeRow | null): Flag | null {
  if (!r) return null;
  const [low, high, cl, ch] = [d(r.low), d(r.high), d(r.criticalLow), d(r.criticalHigh)];
  if (cl && value.lt(cl)) return 'CRITICAL_LOW';
  if (ch && value.gt(ch)) return 'CRITICAL_HIGH';
  if (low && value.lt(low)) return 'LOW';
  if (high && value.gt(high)) return 'HIGH';
  if (!low && !high) return null;
  return 'NORMAL';
}

export const isCriticalFlag = (f: Flag | null) => f === 'CRITICAL_LOW' || f === 'CRITICAL_HIGH';

/** Text printed beside the result: the lab's own wording, else "low - high". */
export function rangeText(r: RangeRow | null): string | null {
  if (!r) return null;
  if (r.displayText) return r.displayText;
  const [low, high] = [d(r.low), d(r.high)];
  if (low && high) return `${low.toString()} - ${high.toString()}`;
  if (low) return `>= ${low.toString()}`;
  if (high) return `<= ${high.toString()}`;
  return r.textNormal;
}
