import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PlatformDb } from '../database/platform-db.service.js';

/** Billing policy (docs/10 §5). Stored in PlatformSetting "billing"; these are only fallbacks. */
export const BillingSettingsSchema = z
  .object({
    /** Days a renewal stays unpaid after period end before GRACE starts. */
    pastDueDays: z.number().int().min(0).max(60).default(3),
    /** Length of GRACE before suspension. */
    graceDays: z.number().int().min(0).max(60).default(7),
    /** Days before period end a renewal invoice is issued. */
    invoiceLeadDays: z.number().int().min(0).max(60).default(7),
    /** Days an invoice is due after issue. */
    invoiceDueDays: z.number().int().min(0).max(60).default(7),
    /** VAT/tax rate applied to subscription invoices, as a decimal string ("14" = 14 %). */
    taxRatePercent: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/).default('0'),
  })
  .strict();

export type BillingSettings = z.output<typeof BillingSettingsSchema>;

@Injectable()
export class BillingSettingsService {
  constructor(private readonly db: PlatformDb) {}

  async get(): Promise<BillingSettings> {
    const row = await this.db.platformSetting.findUnique({ where: { key: 'billing' } });
    return BillingSettingsSchema.parse(row?.value ?? {});
  }

  async set(value: unknown): Promise<BillingSettings> {
    const parsed = BillingSettingsSchema.parse(value);
    await this.db.platformSetting.upsert({ where: { key: 'billing' }, create: { key: 'billing', value: parsed }, update: { value: parsed } });
    return parsed;
  }
}
