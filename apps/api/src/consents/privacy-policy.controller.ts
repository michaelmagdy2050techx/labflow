import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff, Public } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { RequirePermission } from '../rbac/permission.guard.js';
import { TenantRoute } from '../tenancy/surface.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import { currentPolicy, POLICY_LOCALE, POLICY_TYPE } from './consents.js';

const PublishBody = z
  .object({
    content: z
      .string()
      .transform((v) => v.replace(/\r\n?/g, '\n').trim())
      .pipe(z.string().min(50, 'النص قصير قوي. اكتب السياسة كاملة.').max(20_000, 'النص طويل قوي (أقصى حاجة 20000 حرف).')),
  })
  .strict();

const versionsOf = (db: TenantClient) =>
  db.legalDocument.findMany({
    where: { type: POLICY_TYPE, locale: POLICY_LOCALE, publishedAt: { not: null } },
    orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
    select: { version: true, publishedAt: true },
  });

async function overview(db: TenantClient) {
  const current = await currentPolicy(db);
  return { current, versions: await versionsOf(db) };
}

/**
 * The lab's own privacy policy, written by the lab (the platform ships none). Each publish is a new numbered version
 * and old versions stay readable, so a patient's consent always points at the exact text they agreed to.
 */
@ApiTags('privacy')
@TenantRoute()
@Controller('v1/privacy-policy')
export class PrivacyPolicyController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('patients.read', 'settings.manage')
  get(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, overview);
  }

  @Get('versions/:version')
  @RequirePermission('patients.read', 'settings.manage')
  async version(@CurrentStaff() p: StaffPrincipal, @Param('version') version: string) {
    const doc = await this.db.read(p.tenantId, (db) =>
      db.legalDocument.findFirst({ where: { type: POLICY_TYPE, locale: POLICY_LOCALE, version: version.slice(0, 20), publishedAt: { not: null } }, select: { version: true, content: true, publishedAt: true } }),
    );
    if (!doc) throw AppError.notFound('POLICY_VERSION_NOT_FOUND', 'النسخة دي مش موجودة.');
    return doc;
  }

  /** Publishes a new version. Patients who agreed to an older one show as "agreed to an older version" until asked again. */
  @Post()
  @RequirePermission('settings.manage')
  publish(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(PublishBody)) b: z.output<typeof PublishBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const current = await currentPolicy(db);
      if (current?.content === b.content) throw AppError.conflict('POLICY_UNCHANGED', 'النص زي النسخة الحالية بالظبط، مفيش حاجة اتغيرت.');
      const all = await db.legalDocument.findMany({ where: { type: POLICY_TYPE, locale: POLICY_LOCALE }, select: { version: true } });
      const version = String(all.reduce((n, d) => Math.max(n, Number.parseInt(d.version, 10) || 0), 0) + 1);
      await db.legalDocument.create({ data: { tenantId: p.tenantId, type: POLICY_TYPE, locale: POLICY_LOCALE, version, content: b.content, publishedAt: new Date() } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'privacy_policy.publish', entityType: 'LegalDocument', metadata: { version }, meta }, db);
      return overview(db);
    });
  }
}

/** The policy in force, for the lab's public privacy page and for patients before they agree. */
@Public()
@ApiTags('privacy')
@TenantRoute()
@Controller('v1/public/privacy-policy')
export class PublicPrivacyPolicyController {
  constructor(private readonly db: TenantDb) {}

  @Get()
  async get() {
    const policy = await this.db.read(RequestContextStore.tenant().id, currentPolicy);
    return { policy };
  }
}
