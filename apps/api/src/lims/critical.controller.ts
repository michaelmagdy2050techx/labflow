import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { CRITICAL_KEY, CriticalSettings, criticalSettings, openCritical, recipientLabel, WAITING_STATUSES } from './critical.js';
import { canSeeOrder } from './lifecycle.js';
import { dec, person } from './result-shape.js';

const CallBody = z
  .object({
    recipient: z.enum(['DOCTOR', 'PATIENT', 'NURSE', 'OTHER']),
    name: z.string().trim().min(2, 'اكتب اسم اللي كلمته').max(120),
    phone: z.string().trim().max(30).optional().transform((v) => v || null),
    method: z.enum(['PHONE', 'IN_PERSON', 'OTHER']),
    outcome: z.enum(['REACHED', 'NO_ANSWER']),
    readBack: z.boolean().default(false),
    note: z.string().trim().max(300).optional().transform((v) => v || null),
  })
  .strict()
  .refine((b) => b.outcome !== 'REACHED' || b.readBack, { path: ['readBack'], message: 'اطلب منه يكرر النتيجة قدامك، وعلّم إنه كررها.' });
const ListQuery = z.object({ state: z.enum(['open', 'done']).default('open'), branchId: z.uuid().optional() }).strict();

const call = { select: { id: true, recipient: true, name: true, phone: true, method: true, outcome: true, readBack: true, note: true, at: true, resultVersion: true, by: person } } as const;
const itemSelect = {
  id: true, status: true, valueNumeric: true, valueText: true, unit: true, flag: true, refLow: true, refHigh: true, currentVersion: true,
  enteredAt: true, criticalNotifiedAt: true, criticalNotifiedTo: true, criticalEscalatedAt: true,
  enteredBy: person, criticalNotifiedBy: person,
  referenceRange: { select: { criticalLow: true, criticalHigh: true } },
  test: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  specimen: { select: { receivedAtBranch: { select: { id: true, nameAr: true } } } },
  patient: { select: { id: true, patientNo: true, fullNameAr: true, phone: true } },
  order: { select: { id: true, orderNo: true, branch: { select: { id: true, nameAr: true } }, referringDoctor: { select: { id: true, fullNameAr: true, phone: true, clinicName: true } } } },
  criticalCalls: { orderBy: { at: 'asc' as const }, ...call },
} as const;
type Row = Prisma.ResultGetPayload<{ select: typeof itemSelect }>;

const out = (r: Row, escalateAfterMinutes: number, now = Date.now()) => {
  const waitingMin = r.enteredAt ? Math.max(0, Math.floor(((r.criticalNotifiedAt?.getTime() ?? now) - r.enteredAt.getTime()) / 60_000)) : 0;
  const { referenceRange, specimen, criticalCalls, ...rest } = r;
  return {
    ...rest,
    valueNumeric: dec(r.valueNumeric),
    refLow: dec(r.refLow),
    refHigh: dec(r.refHigh),
    criticalLow: dec(referenceRange?.criticalLow ?? null),
    criticalHigh: dec(referenceRange?.criticalHigh ?? null),
    branch: specimen?.receivedAtBranch ?? r.order.branch,
    waitingMin,
    overdue: !r.criticalNotifiedAt && waitingMin >= escalateAfterMinutes,
    // calls about the value as it is now; an amended value starts a new round
    calls: criticalCalls.filter((c) => c.resultVersion === r.currentVersion),
  };
};

/**
 * Critical values that someone has to be told about: the list to work from, the call log, and how long the
 * lab lets one wait before the managers get a reminder.
 */
@ApiTags('results')
@TenantRoute()
@Controller('v1')
export class CriticalController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get('critical-results')
  @RequirePermission('results.read')
  async list(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>) {
    const scope = this.scope(a, q.branchId);
    return this.db.read(p.tenantId, async (db) => {
      const settings = await criticalSettings(db);
      const where: Prisma.ResultWhereInput =
        q.state === 'open'
          ? openCritical(scope)
          : { ...openCritical(scope), criticalNotifiedAt: { not: null, gte: new Date(Date.now() - 7 * 86_400_000) } };
      const rows = await db.result.findMany({
        where,
        orderBy: q.state === 'open' ? { enteredAt: 'asc' } : { criticalNotifiedAt: 'desc' },
        take: 100,
        select: itemSelect,
      });
      return { settings, items: rows.map((r) => out(r, settings.escalateAfterMinutes)) };
    });
  }

  /** For the banner on every page: how many are waiting, and how many waited too long. */
  @Get('critical-results/summary')
  @RequirePermission('results.read')
  async summary(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access) {
    const scope = branchesWith(a, 'results.read');
    return this.db.read(p.tenantId, async (db) => {
      const { escalateAfterMinutes } = await criticalSettings(db);
      const where = openCritical(scope);
      const [open, overdue] = await Promise.all([
        db.result.count({ where }),
        db.result.count({ where: { ...where, enteredAt: { lt: new Date(Date.now() - escalateAfterMinutes * 60_000) } } }),
      ]);
      return { open, overdue, escalateAfterMinutes };
    });
  }

  /** One critical value with who to call and the calls so far, for the call form on the results sheet. */
  @Get('results/:id/critical')
  @RequirePermission('results.read')
  async one(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      const r = await db.result.findUnique({ where: { id }, select: { ...itemSelect, isCritical: true, orderId: true, order: { select: { ...itemSelect.order.select, branchId: true } } } });
      if (!r || !r.isCritical || !(await canSeeOrder(db, a, 'results.read', { id: r.orderId, branchId: r.order.branchId }))) throw AppError.notFound();
      const { escalateAfterMinutes } = await criticalSettings(db);
      return out(r, escalateAfterMinutes);
    });
  }

  /**
   * Logs one attempt to tell someone about a critical value. Reaching them (and hearing the value repeated back)
   * marks the result as told, which approval needs; a missed call stays on the log and the result keeps waiting.
   */
  @Post('results/:id/critical-calls')
  @HttpCode(200)
  @RequirePermission('results.enter')
  async log(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CallBody)) b: z.output<typeof CallBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const r = await this.lock(db, a, id);
      if (!r.isCritical) throw AppError.conflict('NOT_CRITICAL', 'النتيجة دي مش حرجة.');
      if (!(WAITING_STATUSES as readonly string[]).includes(r.status)) throw AppError.conflict('RESULT_NOT_ENTERED', 'النتيجة دي لسه مادخلتش.');
      const now = new Date();
      await db.criticalCall.create({
        data: { tenantId: p.tenantId, resultId: id, resultVersion: r.currentVersion, recipient: b.recipient, name: b.name, phone: b.phone, method: b.method, outcome: b.outcome, readBack: b.readBack, note: b.note, byId: p.userId, at: now },
      });
      const told = b.outcome === 'REACHED' && !r.criticalNotifiedAt;
      if (told) {
        await db.result.update({ where: { id }, data: { criticalNotifiedAt: now, criticalNotifiedById: p.userId, criticalNotifiedTo: `${recipientLabel[b.recipient]}: ${b.name}` } });
      }
      await this.audit.record(p.tenantId, {
        actorType: 'STAFF', actorId: p.userId, action: told ? 'result.critical_notified' : 'result.critical_call', entityType: 'Result', entityId: id,
        metadata: { recipient: b.recipient, method: b.method, outcome: b.outcome, version: r.currentVersion }, meta,
      }, db);
      const { escalateAfterMinutes } = await criticalSettings(db);
      return out(await db.result.findUniqueOrThrow({ where: { id }, select: itemSelect }), escalateAfterMinutes);
    });
  }

  @Get('lab/critical-settings')
  @RequirePermission('results.read', 'settings.manage')
  async getSettings(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, (db) => criticalSettings(db));
  }

  @Put('lab/critical-settings')
  @RequirePermission('settings.manage')
  async putSettings(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(CriticalSettings)) b: CriticalSettings, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      await db.tenantSetting.upsert({ where: { tenantId_key: { tenantId: p.tenantId, key: CRITICAL_KEY } }, create: { tenantId: p.tenantId, key: CRITICAL_KEY, value: b }, update: { value: b } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'settings.critical', entityType: 'TenantSetting', entityId: null, metadata: b, meta }, db);
      return b;
    });
  }

  private scope(a: Access, branchId: string | undefined): 'all' | string[] {
    const scope = branchesWith(a, 'results.read');
    if (!branchId) return scope;
    if (scope !== 'all' && !scope.includes(branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشوف نتايج الفرع ده.');
    return [branchId];
  }

  private async lock(db: TenantClient, a: Access, id: string) {
    await db.$queryRaw`SELECT 1 FROM "Result" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const r = await db.result.findUnique({
      where: { id },
      select: { id: true, orderId: true, status: true, isCritical: true, criticalNotifiedAt: true, currentVersion: true, order: { select: { branchId: true, status: true } }, specimen: { select: { receivedAtBranchId: true } } },
    });
    if (!r || !(await canSeeOrder(db, a, 'results.read', { id: r.orderId, branchId: r.order.branchId }))) throw AppError.notFound();
    if (r.order.status === 'CANCELLED') throw AppError.conflict('ORDER_CANCELLED', 'الطلب ده ملغي.');
    if (!can(a, 'results.enter', r.specimen?.receivedAtBranchId ?? r.order.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تعمل ده على نتايج الفرع ده.');
    return r;
  }
}
