import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service.js';
import type { PlatformPrincipal } from '../auth/auth.types.js';
import { CurrentPlatformUser, RequirePlatformRoles } from '../auth/guards.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PlatformRoute } from '../tenancy/surface.js';
import { BillingSettingsSchema, BillingSettingsService, type BillingSettings } from './billing-settings.js';

@ApiTags('platform-settings')
@PlatformRoute()
@Controller('v1/platform/settings/billing')
export class BillingSettingsController {
  constructor(
    private readonly settings: BillingSettingsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  get(): Promise<BillingSettings> {
    return this.settings.get();
  }

  @Put()
  @RequirePlatformRoles('SUPER_ADMIN')
  async put(@Body(new ZodPipe(BillingSettingsSchema)) body: BillingSettings, @CurrentPlatformUser() p: PlatformPrincipal): Promise<BillingSettings> {
    const saved = await this.settings.set(body);
    await this.audit.platform({ platformUserId: p.platformUserId, action: 'settings.billing', metadata: saved });
    return saved;
  }
}
