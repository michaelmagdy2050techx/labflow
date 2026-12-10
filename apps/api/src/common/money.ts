import { Decimal } from 'decimal.js';
import { z } from 'zod';

/** Money with exactly two decimals, half-up. Never floats (docs/01 constraint). */
export const money = (v: Decimal.Value): string => new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

/** A non-negative amount sent as a string, at most two decimals. */
export const Amount = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, 'المبلغ رقم بحد أقصى خانتين عشريتين')
  .transform((v) => money(v));

/** Prisma Decimal → money string (null stays null). */
export const moneyOrNull = (v: { toString(): string } | null | undefined): string | null => (v == null ? null : money(v.toString()));
