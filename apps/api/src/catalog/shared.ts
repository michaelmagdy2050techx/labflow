import { z } from 'zod';
import { AppError } from '../common/app-error.js';

export const Code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9_-]{0,23}$/, 'الكود حروف إنجليزي وأرقام و - أو _، لحد 24 حرف');

export const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);

/** URL-safe name for the public catalog (from the English name; the code keeps it unique). */
export const slugOf = (nameEn: string, code: string): string => {
  const base = nameEn
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base ? `${base}-${code.toLowerCase()}` : code.toLowerCase();
};

/** Prisma unique violation → a clear 409 on the code field. */
export function codeTaken(e: unknown, what: string): never {
  if (typeof e === 'object' && e && 'code' in e && (e as { code: string }).code === 'P2002') {
    throw AppError.conflict('CODE_TAKEN', `فيه ${what} تاني بنفس الكود.`);
  }
  throw e;
}

/** Tube cap colours the UI can draw (functional colour code of the container). */
export const CAP_COLORS = ['lavender', 'red', 'gold', 'sky', 'grey', 'green'] as const;
