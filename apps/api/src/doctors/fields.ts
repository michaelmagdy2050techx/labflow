import { z } from 'zod';
import { normalizePhone } from '../common/phone.js';

export const text = (max: number, min = 1, message = 'مطلوب') => z.string().trim().min(min, message).max(max);
export const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);
export const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'التاريخ بصيغة YYYY-MM-DD')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'تاريخ مش صحيح');

/** "د. أحمد", "دكتورة منى", "Dr. Ahmed" → the name without the title; screens add "د." themselves. */
export const withoutTitle = (name: string) =>
  name
    .replace(/^\s*(?:د\s*[./]\s*|دكتور(?:ة)?\s+|dr\.?\s+)/i, '')
    .replace(/\s+/g, ' ')
    .trim();

export const DoctorFields = {
  fullNameAr: z
    .string()
    .trim()
    .max(160)
    .transform(withoutTitle)
    .pipe(z.string().min(2, 'اكتب اسم الدكتور')),
  fullNameEn: optText(160).transform((v) => (v ? withoutTitle(v) || null : null)),
  specialty: optText(80),
  licenseNo: optText(40),
  phone: z
    .string()
    .trim()
    .nullable()
    .optional()
    .transform((v, ctx) => {
      if (!v) return null;
      const p = normalizePhone(v);
      if (!p) ctx.addIssue({ code: 'custom', message: 'رقم التليفون مش صحيح' });
      return p;
    }),
  email: z
    .union([z.literal(''), z.email('الإيميل مش صحيح').max(200)])
    .nullable()
    .optional()
    .transform((v) => v?.toLowerCase() || null),
  clinicName: optText(120),
  clinicAddress: optText(300),
};

/** Lab-local calendar day of a moment. */
export const localDate = (at: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number) => isoDay(new Date(dateOf(day).getTime() + n * 86_400_000));

/** First day of the month `n` months before the month of `day` ("2026-12-12", 11 → "2026-01-01"). */
export function monthsBack(day: string, n: number): string {
  const total = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 - n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-01`;
}
