import { Controller, Get, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service.js';
import { Public } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { RequireFeature } from '../entitlements/entitlements.service.js';
import { patientTrends } from '../lims/trends.js';
import { TenantRoute } from '../tenancy/surface.js';
import { CurrentPatient, PatientGuard, type PatientPrincipal } from './patient-session.js';
import { linkedIds } from './people.js';

/**
 * A person's results over time, for the people on the account: only values from released reports, the same
 * numbers, units and normal ranges the reports show. Nothing about who entered or approved them.
 */
@Public()
@ApiTags('patient-portal')
@TenantRoute()
@RequireFeature('module.online_booking')
@UseGuards(PatientGuard)
@Controller('v1/portal/trends')
export class PortalTrendsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get(':patientId')
  trends(@CurrentPatient() p: PatientPrincipal, @Param('patientId', ParseUUIDPipe) patientId: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      if (!(await linkedIds(db, p.accountId)).includes(patientId)) throw AppError.notFound();
      const series = await patientTrends(db, patientId);
      await this.audit.record(p.tenantId, { actorType: 'PATIENT', actorId: p.accountId, action: 'patient.trends_view', entityType: 'Patient', entityId: patientId, metadata: { via: 'portal' }, meta }, db);
      return {
        series: series.map((s) => ({ ...s, points: s.points.map(({ resultId: _, ...x }) => x) })),
      };
    });
  }
}
