import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { labWall } from '../booking/clock.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { day } from '../inventory/stock.js';
import { RequirePermission } from '../rbac/permission.guard.js';
import { TenantRoute } from '../tenancy/surface.js';
import { CONSENT_TYPES, consentView, endOfLabDay, recordConsent } from './consents.js';

const DecisionBody = z
  .object({
    type: z.enum(CONSENT_TYPES),
    granted: z.boolean(),
    doctorId: z.uuid().optional(),
    /** doctor access only: the last day it covers, in the lab's calendar */
    expiresOn: day.optional(),
    policyVersion: z.string().trim().max(20).optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.type === 'DOCTOR_ACCESS' && !b.doctorId) ctx.addIssue({ code: 'custom', path: ['doctorId'], message: 'اختار الدكتور' });
    if (b.type !== 'DOCTOR_ACCESS' && b.doctorId) ctx.addIssue({ code: 'custom', path: ['doctorId'], message: 'الدكتور بيتحدد لمشاركة النتايج بس' });
    if (b.expiresOn && (b.type !== 'DOCTOR_ACCESS' || !b.granted)) ctx.addIssue({ code: 'custom', path: ['expiresOn'], message: 'تاريخ النهاية لمشاركة النتايج مع دكتور بس' });
  });
export type DecisionInput = z.output<typeof DecisionBody>;

/** A day in the lab's calendar → the instant the consent stops; a day already over is refused. */
export async function expiryOf(db: TenantClient, expiresOn: string | undefined): Promise<Date | null> {
  if (!expiresOn) return null;
  const { timezone } = await db.tenant.findFirstOrThrow({ select: { timezone: true } });
  if (expiresOn < labWall(new Date(), timezone).date) throw AppError.badRequest('EXPIRY_PAST', 'تاريخ النهاية لازم يكون النهارده أو بعده.');
  return endOfLabDay(expiresOn, timezone);
}

/**
 * A patient's consents: their privacy policy agreement, result messages, offers, and which doctors may see their results.
 * Decisions are never edited or deleted: each one is a new entry with who recorded it, when, from where, and under
 * which policy or wording version.
 */
@ApiTags('patients')
@TenantRoute()
@Controller('v1/patients/:id/consents')
export class ConsentsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('patients.read')
  get(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      await assertPatient(db, id);
      return consentView(db, id, 'staff');
    });
  }

  /** Records a decision the patient made at the lab. Answers `changed: false` when it was already on file. */
  @Post()
  @HttpCode(200)
  @RequirePermission('patients.consents')
  record(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DecisionBody)) b: DecisionInput, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      await assertPatient(db, id);
      const expiresAt = await expiryOf(db, b.expiresOn);
      const created = await recordConsent(db, this.audit, p.tenantId, id, { ...b, expiresAt }, { type: 'STAFF', id: p.userId }, meta);
      return { changed: created !== null, ...(await consentView(db, id, 'staff')) };
    });
  }
}

async function assertPatient(db: TenantClient, id: string): Promise<void> {
  if (!(await db.patient.count({ where: { id, anonymizedAt: null } }))) throw AppError.notFound();
}
