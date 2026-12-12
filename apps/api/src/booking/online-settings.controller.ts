import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { RequirePermission } from '../rbac/permission.guard.js';
import { TenantRoute } from '../tenancy/surface.js';
import { ONLINE_KEY, OnlineSettings, onlineSettings } from './online-settings.js';

/** The lab's rules for online booking (confirmation, notice for changes, how far ahead). */
@ApiTags('booking')
@TenantRoute()
@Controller('v1/booking/online-settings')
export class OnlineSettingsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('appointments.view', 'appointments.manage', 'appointments.configure')
  get(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, (db) => onlineSettings(db));
  }

  @Put()
  @RequirePermission('appointments.configure')
  put(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(OnlineSettings)) b: z.output<typeof OnlineSettings>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const value = { ...b, noteAr: b.noteAr || null };
      await db.tenantSetting.upsert({ where: { tenantId_key: { tenantId: p.tenantId, key: ONLINE_KEY } }, create: { tenantId: p.tenantId, key: ONLINE_KEY, value }, update: { value } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'booking.online_settings', entityType: 'TenantSetting', entityId: null, metadata: value, meta }, db);
      return value;
    });
  }
}
