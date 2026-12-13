import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { FileStore } from '../files/file-store.service.js';
import { LOGO_TYPES, logoUrl } from '../branding/branding.js';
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
    /** null: the lab has not picked one (the app's own colour applies) */
    primaryColor: string | null;
    /** null: no logo */
    logoUrl: string | null;
    showPoweredBy: boolean;
  } | null;
}

/** Public identity of the lab behind the current host: what the tenant website and apps render. */
@Public()
@ApiTags('tenant')
@TenantRoute()
@Controller('v1/public/tenant')
export class TenantProfileController {
  constructor(
    private readonly db: TenantDb,
    private readonly files: FileStore,
  ) {}

  @Get()
  async get(): Promise<PublicTenantProfile> {
    const { id } = RequestContextStore.tenant();
    const row = await this.db.read(id, (db) =>
      db.tenant.findUnique({
        where: { id },
        select: {
          slug: true, nameAr: true, nameEn: true, defaultLocale: true, timezone: true, currency: true,
          tenantBrandings: { select: { primaryColor: true, logoFileId: true, showPoweredBy: true } },
        },
      }),
    );
    if (!row) throw AppError.notFound();
    const { tenantBrandings, ...rest } = row;
    const b = tenantBrandings[0];
    return { ...rest, branding: b ? { primaryColor: b.primaryColor, logoUrl: logoUrl(b.logoFileId), showPoweredBy: b.showPoweredBy } : null };
  }

  /** The lab's logo, for its sign-in page, patient pages and the browser tab. Public like the lab's name. */
  @Get('logo')
  async logo(@Res() res: Response) {
    const { id } = RequestContextStore.tenant();
    const f = await this.db.read(id, async (db) => {
      const b = await db.tenantBranding.findUnique({ where: { tenantId: id }, select: { logoFileId: true } });
      return b?.logoFileId ? this.files.get(db, id, b.logoFileId).catch(() => null) : null;
    });
    if (!f || !LOGO_TYPES.includes(f.mime)) throw AppError.notFound();
    res.set({
      'Content-Type': f.mime,
      'Content-Length': String(f.bytes.length),
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    });
    res.end(f.bytes);
  }
}
