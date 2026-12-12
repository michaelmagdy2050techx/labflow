import { z } from 'zod';
import type { TenantClient } from '../database/tenant-db.service.js';

export const ONLINE_KEY = 'booking.online';

/** Each lab's own rules for bookings patients make on the website. Nothing here is fixed in code per lab. */
export const OnlineSettings = z
  .object({
    /** false: an online booking waits for staff to confirm it; true: it is confirmed at once */
    autoConfirm: z.boolean(),
    /** a patient may move or cancel a booking only until this many hours before it */
    changeNoticeHours: z.number().int().min(0).max(168),
    /** how far ahead patients may book */
    maxDaysAhead: z.number().int().min(1).max(180),
    /** open (future, not cancelled) online bookings one account may hold at a time */
    maxOpenPerAccount: z.number().int().min(1).max(50),
    /** shown to patients on the booking page, e.g. how to pay */
    noteAr: z.string().trim().max(500).nullable(),
  })
  .strict();
export type OnlineSettings = z.output<typeof OnlineSettings>;

export const DEFAULT_ONLINE: OnlineSettings = { autoConfirm: false, changeNoticeHours: 2, maxDaysAhead: 30, maxOpenPerAccount: 5, noteAr: null };

export async function onlineSettings(db: TenantClient): Promise<OnlineSettings> {
  const s = await db.tenantSetting.findFirst({ where: { key: ONLINE_KEY }, select: { value: true } });
  const parsed = OnlineSettings.partial().safeParse(s?.value ?? {});
  return { ...DEFAULT_ONLINE, ...(parsed.success ? parsed.data : {}) };
}
