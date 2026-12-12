import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { RequireFeature } from '../entitlements/entitlements.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { RequirePermission } from '../rbac/permission.guard.js';
import { TenantRoute } from '../tenancy/surface.js';
import { MAX_PEOPLE, Relation } from './people.js';

const ListQuery = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING') }).strict();
const ApproveBody = z.object({ relation: Relation }).strict();
const RejectBody = z.object({ reason: z.string().trim().max(300).optional() }).strict();

/** Requests about records and accounts that still exist; anonymised or deactivated ones drop out of view. */
const live = { account: { anonymizedAt: null }, patient: { isActive: true, anonymizedAt: null } } satisfies Prisma.PortalLinkRequestWhereInput;

/**
 * Staff decide which of the lab's records a patient-portal account may see. A request is raised when someone
 * signs in with an email a record carries; approving it links the record (with the relation staff choose),
 * rejecting it keeps it out. Rejecting an approved request unlinks the record again.
 */
@ApiTags('patients')
@TenantRoute()
@RequireFeature('module.online_booking')
@Controller('v1/portal-links')
export class PortalLinksController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get('summary')
  @RequirePermission('patients.update')
  summary(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, async (db) => ({ pending: await db.portalLinkRequest.count({ where: { status: 'PENDING', ...live } }) }));
  }

  @Get()
  @RequirePermission('patients.update')
  list(@CurrentStaff() p: StaffPrincipal, @Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>) {
    return this.db.read(p.tenantId, async (db) => {
      const rows = await db.portalLinkRequest.findMany({
        where: { status: q.status, ...live },
        orderBy: q.status === 'PENDING' ? { createdAt: 'asc' } : { decidedAt: 'desc' },
        take: 200,
        select: {
          id: true, status: true, relation: true, reason: true, createdAt: true, decidedAt: true,
          decidedBy: { select: { fullNameAr: true } },
          account: {
            select: {
              id: true, email: true, lastLoginAt: true,
              familyLinks: {
                where: { isActive: true, patient: { isActive: true, anonymizedAt: null } },
                orderBy: { createdAt: 'asc' },
                select: { relation: true, patient: { select: { id: true, patientNo: true, fullNameAr: true } } },
              },
            },
          },
          patient: { select: { id: true, patientNo: true, fullNameAr: true, sex: true, birthDate: true, phone: true, email: true } },
        },
      });
      return {
        items: rows.map(({ account: { familyLinks, ...account }, patient, decidedBy, ...r }) => ({
          ...r,
          decidedBy: decidedBy?.fullNameAr ?? null,
          account: { ...account, people: familyLinks.map((l) => ({ ...l.patient, relation: l.relation })) },
          patient: { ...patient, birthDate: patient.birthDate?.toISOString().slice(0, 10) ?? null },
        })),
      };
    });
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('patients.update')
  approve(
    @CurrentStaff() p: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ApproveBody)) b: z.output<typeof ApproveBody>,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.tx(p.tenantId, async (db) => {
      const r = await lockRequest(db, id);
      if (r.status === 'APPROVED') throw AppError.conflict('LINK_DONE', 'الطلب ده اتوافق عليه قبل كده.');
      // same lock the portal takes when a patient adds a person, so the checks below hold for both
      await db.$executeRaw`SELECT 1 FROM "PatientAccount" WHERE "id" = ${r.accountId}::uuid FOR UPDATE`;
      const others = await db.familyLink.findMany({
        where: { accountId: r.accountId, patientId: { not: r.patientId }, isActive: true, patient: { isActive: true, anonymizedAt: null } },
        select: { relation: true },
      });
      if (b.relation === 'SELF' && others.some((l) => l.relation === 'SELF')) {
        throw AppError.conflict('SELF_EXISTS', 'الحساب ده متسجل فيه صاحبه بالفعل. اختار صلة قرابة تانية.');
      }
      if (others.length >= MAX_PEOPLE) throw AppError.conflict('TOO_MANY_PEOPLE', `الحساب ده فيه ${MAX_PEOPLE} أشخاص، ده الحد.`);
      const back = await db.familyLink.updateMany({ where: { accountId: r.accountId, patientId: r.patientId }, data: { isActive: true, relation: b.relation } });
      if (!back.count) await db.familyLink.createMany({ data: [{ tenantId: p.tenantId, accountId: r.accountId, patientId: r.patientId, relation: b.relation }] });
      await db.portalLinkRequest.update({ where: { id }, data: { status: 'APPROVED', relation: b.relation, decidedById: p.userId, decidedAt: new Date(), reason: null } });
      await this.audit.record(
        p.tenantId,
        { actorType: 'STAFF', actorId: p.userId, action: 'portal.link_approve', entityType: 'Patient', entityId: r.patientId, metadata: { requestId: id, accountId: r.accountId, relation: b.relation }, meta },
        db,
      );
      return { status: 'APPROVED' as const };
    });
  }

  /** Turns a request down, or unlinks a record approved earlier. The reason stays with the lab. */
  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('patients.update')
  reject(
    @CurrentStaff() p: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(RejectBody)) b: z.output<typeof RejectBody>,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.tx(p.tenantId, async (db) => {
      const r = await lockRequest(db, id);
      if (r.status === 'REJECTED') throw AppError.conflict('LINK_DONE', 'الطلب ده اترفض قبل كده.');
      if (r.status === 'APPROVED') await db.familyLink.updateMany({ where: { accountId: r.accountId, patientId: r.patientId }, data: { isActive: false } });
      await db.portalLinkRequest.update({ where: { id }, data: { status: 'REJECTED', decidedById: p.userId, decidedAt: new Date(), reason: b.reason || null } });
      await this.audit.record(
        p.tenantId,
        {
          actorType: 'STAFF', actorId: p.userId, action: r.status === 'APPROVED' ? 'portal.unlink' : 'portal.link_reject', entityType: 'Patient', entityId: r.patientId,
          metadata: { requestId: id, accountId: r.accountId, reason: b.reason || null }, meta,
        },
        db,
      );
      return { status: 'REJECTED' as const };
    });
  }
}

async function lockRequest(db: TenantClient, id: string) {
  await db.$executeRaw`SELECT 1 FROM "PortalLinkRequest" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const r = await db.portalLinkRequest.findFirst({ where: { id, ...live }, select: { status: true, accountId: true, patientId: true } });
  if (!r) throw AppError.notFound('LINK_NOT_FOUND', 'الطلب ده مش موجود.');
  return r;
}
