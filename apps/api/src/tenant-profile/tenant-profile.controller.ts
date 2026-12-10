import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';

export interface PublicTenantProfile {
  slug: string;
  nameAr: string;
  nameEn: string;
  defaultLocale: string;
  timezone: string;
  currency: string;
  branding: {
    primaryColor: string;
    secondaryColor: string;
    accentColor: string;
    showPoweredBy: boolean;
  } | null;
}

/** Public identity of the lab behind the current host: what the tenant website and apps render. */
@Public()
@ApiTags('tenant')
@TenantRoute()
@Controller('v1/tenant/profile')
export class TenantProfileController {
  constructor(private readonly db: TenantDb) {}

  @Get()
  async get(): Promise<PublicTenantProfile> {
    const { id } = RequestContextStore.tenant();
    const row = await this.db.read(id, (db) =>
      db.tenant.findUnique({
        where: { id },
        select: {
          slug: true, nameAr: true, nameEn: true, defaultLocale: true, timezone: true, currency: true,
          tenantBrandings: { select: { primaryColor: true, secondaryColor: true, accentColor: true, showPoweredBy: true } },
        },
      }),
    );
    if (!row) throw AppError.notFound();
    const { tenantBrandings, ...rest } = row;
    return { ...rest, branding: tenantBrandings[0] ?? null };
  }
}
