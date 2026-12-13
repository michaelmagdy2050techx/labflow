import { Body, Controller, Delete, Get, Headers, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { FileStore } from '../files/file-store.service.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { BrandingBody, LOGO_TYPES, logoUrl, MAX_LOGO_BYTES } from './branding.js';

const MANAGE = 'settings.branding';

/** The lab's look is one for all branches, so only someone who manages settings lab-wide changes it. */
function labWide(a: Access) {
  if (branchesWith(a, MANAGE) !== 'all') throw AppError.forbidden('OUT_OF_SCOPE', 'شكل المعمل واحد لكل الفروع، ومحتاج صلاحية هوية المعمل على كل الفروع.');
}

/**
 * The lab's logo, colour and report footer. New reports use them; a report already made keeps the look it
 * was made with (it is the record of what was given to the patient).
 */
@ApiTags('lab')
@TenantRoute()
@Controller('v1/lab/branding')
export class BrandingController {
  constructor(
    private readonly db: TenantDb,
    private readonly files: FileStore,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission(MANAGE)
  async get(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, (db) => this.view(db, p.tenantId));
  }

  @Put()
  @RequirePermission(MANAGE)
  async put(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(BrandingBody)) b: BrandingBody, @Meta() meta: RequestMeta) {
    labWide(a);
    return this.db.tx(p.tenantId, async (db) => {
      const before = await db.tenantBranding.findUnique({ where: { tenantId: p.tenantId }, select: { primaryColor: true, reportFooterAr: true } });
      await db.tenantBranding.upsert({ where: { tenantId: p.tenantId }, create: { tenantId: p.tenantId, ...b }, update: b });
      await this.audit.record(
        p.tenantId,
        {
          actorType: 'STAFF', actorId: p.userId, action: 'settings.branding', entityType: 'TenantBranding', entityId: p.tenantId,
          metadata: { primaryColor: { from: before?.primaryColor ?? null, to: b.primaryColor }, footerChanged: (before?.reportFooterAr ?? null) !== b.reportFooterAr },
          meta,
        },
        db,
      );
      return this.view(db, p.tenantId);
    });
  }

  /** The logo as the raw request body: PNG, JPEG or WEBP, up to 1 MB. */
  @Put('logo')
  @RequirePermission(MANAGE)
  async logo(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Req() req: Request,
    @Headers('content-type') type: string | undefined,
    @Headers('x-file-name') fileName: string | undefined,
    @Meta() meta: RequestMeta,
  ) {
    labWide(a);
    const upload = { bytes: req.body as Buffer, mime: (type ?? '').split(';')[0]!.trim().toLowerCase(), fileName };
    if (!LOGO_TYPES.includes(upload.mime)) throw AppError.badRequest('FILE_TYPE_NOT_ALLOWED', 'اللوجو لازم يكون صورة PNG أو JPG أو WEBP.');
    this.files.validate(upload);
    if (upload.bytes.length > MAX_LOGO_BYTES) throw AppError.badRequest('FILE_TOO_LARGE', 'أقصى حجم للوجو 1 ميجا. صغّر الصورة وارفعها تاني.');
    return this.db.tx(p.tenantId, async (db) => {
      await db.$queryRaw`SELECT 1 FROM "TenantBranding" WHERE "tenantId" = ${p.tenantId}::uuid FOR UPDATE`;
      const before = await db.tenantBranding.findUnique({ where: { tenantId: p.tenantId }, select: { logoFileId: true } });
      const fileId = await this.files.put(db, p.tenantId, 'TENANT_LOGO', upload, p.userId);
      await db.tenantBranding.upsert({ where: { tenantId: p.tenantId }, create: { tenantId: p.tenantId, logoFileId: fileId }, update: { logoFileId: fileId } });
      if (before?.logoFileId) await this.files.retire(db, before.logoFileId);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'settings.branding_logo', entityType: 'TenantBranding', entityId: p.tenantId, metadata: { fileId, replaced: before?.logoFileId ?? null, bytes: upload.bytes.length }, meta }, db);
      return this.view(db, p.tenantId);
    });
  }

  @Delete('logo')
  @RequirePermission(MANAGE)
  async removeLogo(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Meta() meta: RequestMeta) {
    labWide(a);
    return this.db.tx(p.tenantId, async (db) => {
      await db.$queryRaw`SELECT 1 FROM "TenantBranding" WHERE "tenantId" = ${p.tenantId}::uuid FOR UPDATE`;
      const before = await db.tenantBranding.findUnique({ where: { tenantId: p.tenantId }, select: { logoFileId: true } });
      if (before?.logoFileId) {
        await db.tenantBranding.update({ where: { tenantId: p.tenantId }, data: { logoFileId: null } });
        await this.files.retire(db, before.logoFileId);
        await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'settings.branding_logo_removed', entityType: 'TenantBranding', entityId: p.tenantId, metadata: { fileId: before.logoFileId }, meta }, db);
      }
      return this.view(db, p.tenantId);
    });
  }

  private async view(db: TenantClient, tenantId: string) {
    const b = await db.tenantBranding.findUnique({ where: { tenantId }, select: { primaryColor: true, reportFooterAr: true, logoFileId: true } });
    const file = b?.logoFileId ? await db.storedFile.findUnique({ where: { id: b.logoFileId }, select: { fileName: true, sizeBytes: true, mime: true } }) : null;
    return {
      primaryColor: b?.primaryColor ?? null,
      reportFooterAr: b?.reportFooterAr ?? null,
      logo: file ? { url: logoUrl(b!.logoFileId), fileName: file.fileName, mime: file.mime, sizeBytes: Number(file.sizeBytes) } : null,
    };
  }
}
