import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Public } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { CONSENT_TYPES, consentView, currentPolicy, recordConsent } from '../consents/consents.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { RequireFeature } from '../entitlements/entitlements.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { CurrentPatient, PatientGuard, type PatientPrincipal } from './patient-session.js';

const DecisionBody = z
  .object({
    patientId: z.uuid(),
    type: z.enum(CONSENT_TYPES),
    granted: z.boolean(),
    doctorId: z.uuid().optional(),
    policyVersion: z.string().trim().max(20).optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.type === 'DOCTOR_ACCESS' && !b.doctorId) ctx.addIssue({ code: 'custom', path: ['doctorId'], message: 'اختار الدكتور' });
    if (b.type !== 'DOCTOR_ACCESS' && b.doctorId) ctx.addIssue({ code: 'custom', path: ['doctorId'], message: 'الدكتور بيتحدد لمشاركة النتايج بس' });
  });

async function people(db: TenantClient, accountId: string) {
  // one after the other: they share the transaction connection
  const links = await db.familyLink.findMany({
    where: { accountId, isActive: true, patient: { isActive: true, anonymizedAt: null } },
    orderBy: { createdAt: 'asc' },
    select: { relation: true, patient: { select: { id: true, fullNameAr: true } } },
  });
  const out = [];
  for (const l of links) {
    const { policy: _, ...view } = await consentView(db, l.patient.id, 'patient');
    out.push({ patientId: l.patient.id, fullNameAr: l.patient.fullNameAr, relation: l.relation, ...view });
  }
  const policy = await currentPolicy(db);
  return { policy: policy ? { version: policy.version, publishedAt: policy.publishedAt } : null, people: out };
}

/**
 * Consents of the people on the account, decided by the account holder (as they book and read results for them).
 * Sharing results with a doctor is set up at the lab; from here it can only be stopped.
 */
@Public()
@ApiTags('patient-portal')
@TenantRoute()
@RequireFeature('module.online_booking')
@UseGuards(PatientGuard)
@Controller('v1/portal/consents')
export class PortalConsentsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  list(@CurrentPatient() p: PatientPrincipal) {
    return this.db.read(p.tenantId, (db) => people(db, p.accountId));
  }

  @Post()
  @HttpCode(200)
  record(@CurrentPatient() p: PatientPrincipal, @Body(new ZodPipe(DecisionBody)) b: z.output<typeof DecisionBody>, @Meta() meta: RequestMeta) {
    if (b.type === 'DOCTOR_ACCESS' && b.granted) throw AppError.badRequest('DOCTOR_GRANT_AT_LAB', 'مشاركة النتايج مع دكتور بتتسجل في المعمل. من هنا تقدر توقفها بس.');
    return this.db.tx(p.tenantId, async (db) => {
      const held = await db.familyLink.count({ where: { accountId: p.accountId, patientId: b.patientId, isActive: true, patient: { isActive: true, anonymizedAt: null } } });
      if (!held) throw AppError.notFound();
      const { patientId, ...d } = b;
      const created = await recordConsent(db, this.audit, p.tenantId, patientId, d, { type: 'PATIENT', id: p.accountId, accountId: p.accountId }, meta);
      return { changed: created !== null, ...(await people(db, p.accountId)) };
    });
  }
}
