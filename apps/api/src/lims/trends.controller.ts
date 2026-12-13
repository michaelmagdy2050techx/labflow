import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import type { Access } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { patientTrends, readableResults } from './trends.js';

const TrendQuery = z.object({ testId: z.uuid().optional() }).strict();

/** How a patient's results moved over time, from the values they were given (released or amended after release). */
@ApiTags('results')
@TenantRoute()
@Controller('v1/patients/:id/trends')
export class TrendsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('results.read')
  trends(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(TrendQuery)) q: z.output<typeof TrendQuery>,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.tx(p.tenantId, async (db) => {
      const patient = await db.patient.findUnique({ where: { id }, select: { id: true, fullNameAr: true } });
      if (!patient) throw AppError.notFound();
      const series = await patientTrends(db, id, readableResults(a), q.testId);
      // a history of results across visits: who looked at it is on record, like the medical file
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'patient.trends_view', entityType: 'Patient', entityId: id, metadata: { testId: q.testId ?? null }, meta }, db);
      return { patient, series };
    });
  }
}
