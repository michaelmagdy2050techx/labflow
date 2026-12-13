import { z } from 'zod';
import type { TenantClient } from '../database/tenant-db.service.js';
import type { Prisma } from '../generated/prisma/client.js';

export const CRITICAL_KEY = 'critical.alerts';

/**
 * How the lab handles critical values that nobody has been told about yet: after how many minutes the managers
 * are emailed (a reminder with no patient or result in it). A workflow setting, not a medical one.
 */
export const CriticalSettings = z
  .object({
    escalateAfterMinutes: z.coerce.number().int().min(5, 'أقل حاجة 5 دقايق').max(240, 'أقصى حاجة 240 دقيقة'),
    emailManagers: z.boolean(),
  })
  .strict();
export type CriticalSettings = z.output<typeof CriticalSettings>;
const DEFAULTS: CriticalSettings = { escalateAfterMinutes: 30, emailManagers: true };

export async function criticalSettings(db: TenantClient): Promise<CriticalSettings> {
  const s = await db.tenantSetting.findFirst({ where: { key: CRITICAL_KEY }, select: { value: true } });
  const parsed = CriticalSettings.safeParse(s?.value);
  return parsed.success ? parsed.data : DEFAULTS;
}

/** Result states in which a critical value waits for someone to be told: entered, not cancelled or pending. */
export const WAITING_STATUSES = ['ENTERED', 'TECHNICALLY_REVIEWED', 'APPROVED', 'RELEASED', 'AMENDED'] as const;

/** Critical values in these branches (where the work was done, or the order's branch) that nobody was told about. */
export const openCritical = (scope: 'all' | string[]): Prisma.ResultWhereInput => ({
  isCritical: true,
  criticalNotifiedAt: null,
  status: { in: [...WAITING_STATUSES] },
  order: { status: { not: 'CANCELLED' } },
  ...(scope === 'all' ? {} : { OR: [{ specimen: { receivedAtBranchId: { in: scope } } }, { specimenId: null, order: { branchId: { in: scope } } }] }),
});

export const recipientLabel = { DOCTOR: 'الطبيب', PATIENT: 'المريض', NURSE: 'التمريض', OTHER: 'شخص تاني' } as const;
