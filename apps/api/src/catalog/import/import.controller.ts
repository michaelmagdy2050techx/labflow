import { Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import type { StaffPrincipal } from '../../auth/auth.types.js';
import { CurrentStaff } from '../../auth/guards.js';
import { AppError } from '../../common/app-error.js';
import { Meta, type RequestMeta } from '../../common/request-meta.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { TenantDb } from '../../database/tenant-db.service.js';
import { CurrentAccess, RequirePermission } from '../../rbac/permission.guard.js';
import type { Access } from '../../rbac/rbac.service.js';
import { TenantRoute } from '../../tenancy/surface.js';
import { buildPlan, exportCatalog, type Plan } from './plan.js';

const ApplyQuery = z.object({
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/, 'راجع الملف الأول قبل الحفظ'),
  reason: z.string().trim().max(300).optional(),
});

/** The uploaded file: sent as the raw body with the text/csv type. */
function csvOf(req: Request): { bytes: Buffer; fileName: string | null } {
  if (!Buffer.isBuffer(req.body) || !req.is('text/csv')) throw AppError.badRequest('IMPORT_FILE_INVALID', 'ارفع ملف CSV.');
  let fileName: string | null = null;
  const raw = req.header('x-file-name');
  if (raw) {
    try {
      fileName = decodeURIComponent(raw).split(/[\\/]/).pop()!.slice(0, 120) || null;
    } catch {
      fileName = null;
    }
  }
  return { bytes: req.body, fileName };
}

const publicPlan = ({ ops: _ops, ...plan }: Plan) => plan;

/**
 * Bringing tests and prices in from a spreadsheet: the file is checked and every change shown first (preview), then
 * the same file is applied in one transaction, only if it is exactly what was reviewed and has no errors.
 */
@ApiTags('catalog')
@TenantRoute()
@Controller('v1/catalog/import')
export class CatalogImportController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  /** The current catalog in the import format (columns only when it is empty). */
  @Get('export')
  @RequirePermission('catalog.read')
  export(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, (db) => exportCatalog(db));
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermission('catalog.update')
  async preview(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Req() req: Request) {
    const { bytes, fileName } = csvOf(req);
    return publicPlan(await this.db.read(p.tenantId, (db) => buildPlan(db, a, bytes, fileName)));
  }

  @Post()
  @HttpCode(200)
  @RequirePermission('catalog.update')
  async apply(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Req() req: Request, @Query(new ZodPipe(ApplyQuery)) q: z.output<typeof ApplyQuery>, @Meta() meta: RequestMeta) {
    const { bytes, fileName } = csvOf(req);
    return this.db.tx(
      p.tenantId,
      async (db) => {
        // one import at a time per lab, so two people cannot apply plans made from the same state
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`catalog-import:${p.tenantId}`}, 0))`;
        const plan = await buildPlan(db, a, bytes, fileName);
        if (plan.summary.errors) throw AppError.badRequest('IMPORT_HAS_ERRORS', 'الملف فيه أخطاء. صلّحها وارفعه تاني.');
        if (plan.fingerprint !== q.fingerprint) throw AppError.conflict('IMPORT_STALE', 'دليل التحاليل اتغيّر من ساعة ما راجعت الملف. راجعه تاني قبل الحفظ.');
        const reason = q.reason ?? '';
        if (plan.needsReason && reason.length < 3) throw AppError.badRequest('REASON_REQUIRED', 'اكتب سبب تغيير الأسعار (زي «أسعار السنة الجديدة»).');
        const result = { created: plan.summary.create, updated: plan.summary.update, unchanged: plan.summary.unchanged, priceChanges: plan.summary.priceChanges };
        if (!plan.ops.length) return result;

        const history: { testId?: string; packageId?: string; branchId?: string; oldPrice: string | null; newPrice: string; reason: string }[] = [];
        const creates = plan.ops.flatMap((o) => (o.kind === 'TEST' && o.action === 'CREATE' ? [o] : []));
        if (creates.length) {
          const made = await db.test.createManyAndReturn({ data: creates.map((o) => ({ tenantId: p.tenantId, ...o.data }) as never), select: { id: true, code: true } });
          const idOf = new Map(made.map((t) => [t.code, t.id]));
          const availability: { tenantId: string; testId: string; branchId: string; isAvailable: boolean; priceOverride: string }[] = [];
          for (const o of creates) {
            const testId = idOf.get(o.code)!;
            history.push({ testId, oldPrice: null, newPrice: o.price, reason: 'سعر أول إضافة (من ملف)' });
            for (const b of o.branches) {
              availability.push({ tenantId: p.tenantId, testId, branchId: b.branchId, isAvailable: true, priceOverride: b.to });
              history.push({ testId, branchId: b.branchId, oldPrice: null, newPrice: b.to, reason: 'سعر خاص بالفرع (من ملف)' });
            }
          }
          if (availability.length) await db.testBranchAvailability.createMany({ data: availability });
        }
        for (const o of plan.ops) {
          if (o.action !== 'UPDATE') continue;
          if (o.kind === 'PACKAGE') {
            await db.testPackage.update({ where: { id: o.id }, data: o.data });
            if (o.price) history.push({ packageId: o.id, oldPrice: o.price.from, newPrice: o.price.to, reason });
            continue;
          }
          if (Object.keys(o.data).length) await db.test.update({ where: { id: o.id }, data: o.data });
          if (o.price) history.push({ testId: o.id, oldPrice: o.price.from, newPrice: o.price.to, reason });
          for (const b of o.branches) {
            await db.testBranchAvailability.upsert({
              where: { tenantId_testId_branchId: { tenantId: p.tenantId, testId: o.id, branchId: b.branchId } },
              create: { tenantId: p.tenantId, testId: o.id, branchId: b.branchId, isAvailable: true, priceOverride: b.to },
              update: { priceOverride: b.to },
            });
            history.push({ testId: o.id, branchId: b.branchId, oldPrice: b.from, newPrice: b.to, reason });
          }
        }
        if (history.length) await db.priceHistory.createMany({ data: history.map((h) => ({ tenantId: p.tenantId, changedById: p.userId, ...h })) });

        await this.audit.record(
          p.tenantId,
          {
            actorType: 'STAFF',
            actorId: p.userId,
            action: 'catalog.import',
            entityType: 'TestCatalog',
            metadata: {
              fileName,
              reason: plan.needsReason ? reason : null,
              ...result,
              changes: plan.rows
                .filter((r) => r.action === 'CREATE' || r.action === 'UPDATE')
                .map((r) => ({ kind: r.kind, code: r.code, action: r.action, changes: r.changes.map((c) => ({ field: c.field, from: c.from, to: c.to })) })),
            },
            meta,
          },
          db,
        );
        return result;
      },
      { timeout: 120_000 },
    );
  }
}
