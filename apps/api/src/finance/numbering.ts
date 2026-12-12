import type { TenantClient } from '../database/tenant-db.service.js';
import { nextSequence } from '../common/sequence.js';

/** "2612" (yymm) of a moment in the lab's own time zone; numbers restart every month. */
export function periodOf(at: Date, timeZone: string): { yymm: string; month: string } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(at);
  const y = parts.find((p) => p.type === 'year')!.value;
  const m = parts.find((p) => p.type === 'month')!.value;
  return { yymm: `${y.slice(2)}${m}`, month: `${y}-${m}` };
}

export async function labClock(db: TenantClient): Promise<{ timeZone: string; currency: string }> {
  const t = await db.tenant.findFirstOrThrow({ select: { timezone: true, currency: true } });
  return { timeZone: t.timezone, currency: t.currency };
}

/** ORD-2612-00001, INV-2612-00001, RCT-2612-00001: sequential per lab and month, never reused. */
export async function nextNumber(db: TenantClient, tenantId: string, kind: 'ORD' | 'INV' | 'RCT' | 'EXP' | 'PO' | 'APT' | 'HV' | 'CTR' | 'DSP', timeZone: string): Promise<string> {
  const { yymm, month } = periodOf(new Date(), timeZone);
  const n = await nextSequence(db, tenantId, kind, month);
  return `${kind}-${yymm}-${n.toString().padStart(5, '0')}`;
}
