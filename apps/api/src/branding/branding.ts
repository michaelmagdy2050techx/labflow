import { z } from 'zod';

/** Buttons and links are drawn in the lab's colour with white text on top, so the colour must be dark enough. */
export const MIN_CONTRAST = 4.5;
export const MAX_LOGO_BYTES = 1024 * 1024;
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const FOOTER_MAX = 300;
const FOOTER_LINES = 4;

const channel = (hex: string, i: number) => {
  const v = parseInt(hex.slice(i, i + 2), 16) / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
/** WCAG contrast ratio of a #rrggbb colour against white. */
export const contrastWithWhite = (hex: string) => {
  const l = 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
  return 1.05 / (l + 0.05);
};

export const BrandingBody = z
  .object({
    primaryColor: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^#[0-9a-f]{6}$/, 'اختار لون بالشكل ده: #1f4fa3')
      .refine((c) => contrastWithWhite(c) >= MIN_CONTRAST, 'اللون ده فاتح، والكلام الأبيض عليه مش هيتقري. اختار درجة أغمق.')
      .nullable(),
    reportFooterAr: z
      .string()
      .trim()
      .max(FOOTER_MAX, `أقصى طول ${FOOTER_MAX} حرف`)
      .refine((t) => t.split('\n').length <= FOOTER_LINES, `أقصى عدد ${FOOTER_LINES} سطور`)
      .nullable()
      .transform((v) => (v ? v.replace(/[ \t]+\n/g, '\n') : null)),
  })
  .strict();
export type BrandingBody = z.output<typeof BrandingBody>;

/** Where browsers fetch the logo; the file id in the query makes a new logo a new address (no stale caches). */
export const logoUrl = (fileId: string | null | undefined) => (fileId ? `/api/v1/public/tenant/logo?v=${fileId.slice(-12)}` : null);
