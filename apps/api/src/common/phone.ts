/**
 * Normalises a phone number to E.164. Local Egyptian mobiles (01xxxxxxxxx) get +20;
 * other countries must be entered with their + prefix. Returns null if it is not a plausible number.
 */
export function normalizePhone(raw: string, defaultCountryCode = '20'): string | null {
  const s = raw.trim().replace(/[\s()-]/g, '');
  let digits: string;
  if (s.startsWith('+')) digits = s.slice(1);
  else if (s.startsWith('00')) digits = s.slice(2);
  else if (s.startsWith('0')) digits = defaultCountryCode + s.slice(1);
  else digits = s;
  if (!/^\d{8,15}$/.test(digits)) return null;
  return `+${digits}`;
}
