import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { Code } from '../catalog/shared.js';
import { labClock } from '../finance/numbering.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { AT_LAB, canSeeOrder, newBarcode, specimenEvent, syncOrder } from './lifecycle.js';

const names = { nameAr: z.string().trim().min(2).max(120), nameEn: z.string().trim().min(2).max(120) };
const ReasonBody = z.object({ code: Code, ...names, requiresRecollection: z.boolean().default(true), isActive: z.boolean().default(true) }).strict();
const ReceiveBody = z.object({ barcode: z.string().trim().regex(/^\d{6,20}$/, 'الباركود أرقام بس'), branchId: z.uuid() }).strict();
const RejectBody = z
  .object({
    reasonId: z.uuid(),
    note: z
      .string()
      .trim()
      .max(300)
      .nullable()
      .optional()
      .transform((v) => v || null),
  })
  .strict();
const ListQuery = z.object({
  branchId: z.uuid().optional(),
  status: z.enum(['PENDING_COLLECTION', 'COLLECTED', 'RECEIVED', 'REJECTED']).optional(),
  q: z.string().trim().max(60).default(''),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * Generic wording a lab can start from with one click (it can rename, add or switch them off). Nothing is
 * created until the lab asks for it.
 */
const STANDARD_REASONS = [
  { code: 'HEMOLYZED', nameAr: 'العينة متكسرة (هيموليسس)', nameEn: 'Hemolyzed', requiresRecollection: true },
  { code: 'CLOTTED', nameAr: 'العينة متجلطة', nameEn: 'Clotted', requiresRecollection: true },
  { code: 'INSUFFICIENT', nameAr: 'الكمية مش كفاية', nameEn: 'Insufficient volume', requiresRecollection: true },
  { code: 'WRONG_CONTAINER', nameAr: 'أنبوبة غلط', nameEn: 'Wrong container', requiresRecollection: true },
  { code: 'LABEL_MISMATCH', nameAr: 'الملصق ناقص أو مش مطابق', nameEn: 'Missing or mismatched label', requiresRecollection: true },
  { code: 'LIPEMIC', nameAr: 'دهون عالية في العينة', nameEn: 'Lipemic', requiresRecollection: false },
];

const reasonSelect = { id: true, code: true, nameAr: true, nameEn: true, requiresRecollection: true, isActive: true } as const;
const person = { select: { id: true, fullNameAr: true } } as const;
const specimenSelect = {
  id: true, barcode: true, status: true, orderId: true, createdAt: true, collectedAt: true, receivedAt: true, rejectedAt: true, rejectionNote: true, recollectionOfId: true,
  specimenType: { select: { id: true, code: true, nameAr: true, nameEn: true } },
  containerType: { select: { id: true, code: true, nameAr: true, capColor: true } },
  collectedBy: person, receivedBy: person, rejectedBy: person,
  collectedAtBranch: { select: { id: true, nameAr: true } },
  receivedAtBranch: { select: { id: true, nameAr: true } },
  rejectionReason: { select: { id: true, nameAr: true, requiresRecollection: true } },
  orderItems: { where: { status: { not: 'CANCELLED' as const } }, select: { id: true, nameArSnapshot: true, nameEnSnapshot: true, test: { select: { code: true } } } },
} as const;
type SpecimenRow = { orderItems: { id: string; nameArSnapshot: string; nameEnSnapshot: string; test: { code: string } | null }[] } & Record<string, unknown>;
const specimenOut = ({ orderItems, ...s }: SpecimenRow) => ({ ...s, tests: orderItems.map((i) => ({ itemId: i.id, code: i.test?.code ?? null, nameAr: i.nameArSnapshot, nameEn: i.nameEnSnapshot })) });

/**
 * Specimens from the moment an order's tubes are labelled to the moment the lab accepts or rejects them.
 * One tube per specimen type and container; every step is timestamped with who did it and where.
 */
@ApiTags('specimens')
@TenantRoute()
@Controller('v1')
export class SpecimensController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  // --- rejection reasons (the lab's own list) ---

  @Get('catalog/rejection-reasons')
  @RequirePermission('specimens.read')
  reasons(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, (db) => db.rejectionReason.findMany({ orderBy: [{ isActive: 'desc' }, { nameAr: 'asc' }], select: reasonSelect }));
  }

  @Post('catalog/rejection-reasons')
  @RequirePermission('catalog.update')
  async createReason(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(ReasonBody)) b: z.output<typeof ReasonBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const r = await db.rejectionReason.create({ data: { tenantId: p.tenantId, ...b }, select: reasonSelect }).catch(taken);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'catalog.rejection_reason_create', entityType: 'RejectionReason', entityId: r.id, meta }, db);
      return r;
    });
  }

  @Post('catalog/rejection-reasons/standard')
  @HttpCode(200)
  @RequirePermission('catalog.update')
  async standardReasons(@CurrentStaff() p: StaffPrincipal, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const have = new Set((await db.rejectionReason.findMany({ select: { code: true } })).map((r) => r.code));
      const add = STANDARD_REASONS.filter((r) => !have.has(r.code));
      if (add.length) await db.rejectionReason.createMany({ data: add.map((r) => ({ tenantId: p.tenantId, ...r })) });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'catalog.rejection_reason_standard', entityType: 'RejectionReason', metadata: { added: add.map((r) => r.code) }, meta }, db);
      return db.rejectionReason.findMany({ orderBy: { nameAr: 'asc' }, select: reasonSelect });
    });
  }

  @Patch('catalog/rejection-reasons/:id')
  @RequirePermission('catalog.update')
  async updateReason(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReasonBody.partial().strict())) b: Partial<z.output<typeof ReasonBody>>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      if (!(await db.rejectionReason.count({ where: { id } }))) throw AppError.notFound();
      const r = await db.rejectionReason.update({ where: { id }, data: b, select: reasonSelect }).catch(taken);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'catalog.rejection_reason_update', entityType: 'RejectionReason', entityId: id, metadata: b, meta }, db);
      return r;
    });
  }

  // --- specimens ---

  @Get('specimens')
  @RequirePermission('specimens.read')
  async list(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>) {
    if (q.branchId && !can(a, 'specimens.read', q.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشوف عينات الفرع ده.');
    const scope = q.branchId ? [q.branchId] : branchesWith(a, 'specimens.read');
    // a specimen belongs to the branch that ordered it and, once there, to the branch that received it
    const inScope = scope === 'all' ? {} : { OR: [{ order: { branchId: { in: scope } } }, { receivedAtBranchId: { in: scope } }] };
    const search = q.q
      ? { OR: [{ barcode: { startsWith: q.q } }, { order: { orderNo: { contains: q.q, mode: 'insensitive' as const } } }, { patient: { fullNameAr: { contains: q.q, mode: 'insensitive' as const } } }] }
      : {};
    return this.db.read(p.tenantId, async (db) => {
      const where = { AND: [inScope, search, q.status ? { status: q.status } : {}, { order: { status: { not: 'CANCELLED' as const } } }] };
      const [total, rows] = await Promise.all([
        db.specimen.count({ where }),
        db.specimen.findMany({
          where,
          orderBy: { createdAt: q.status === 'PENDING_COLLECTION' ? 'asc' : 'desc' },
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
          select: {
            ...specimenSelect,
            order: { select: { id: true, orderNo: true, priority: true, branch: { select: { id: true, nameAr: true } } } },
            patient: { select: { id: true, patientNo: true, fullNameAr: true } },
          },
        }),
      ]);
      return { total, page: q.page, pageSize: q.pageSize, items: rows.map(specimenOut) };
    });
  }

  @Get('orders/:id/specimens')
  @RequirePermission('specimens.read')
  async ofOrder(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, (db) => this.orderSpecimens(db, id, a));
  }

  /**
   * Groups the order's tests that still need a specimen into tubes (one per specimen type and container) and
   * gives each a barcode. Safe to call again: only tests without a tube are grouped. Calculated tests need
   * no tube. Each test also gets its (empty) result line here.
   */
  @Post('orders/:id/specimens/generate')
  @HttpCode(200)
  @RequirePermission('specimens.labels')
  async generate(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const o = await db.order.findUnique({ where: { id }, select: { id: true, status: true, branchId: true, patientId: true } });
      if (!o || !can(a, 'specimens.read', o.branchId)) throw AppError.notFound();
      if (!can(a, 'specimens.labels', o.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تجهز عينات طلبات الفرع ده.');
      if (o.status === 'CANCELLED') throw AppError.conflict('ORDER_CANCELLED', 'الطلب ملغي.');
      await db.$queryRaw`SELECT 1 FROM "Order" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const items = await db.orderItem.findMany({
        where: { orderId: id, testId: { not: null }, status: { not: 'CANCELLED' } },
        select: { id: true, specimenId: true, nameArSnapshot: true, test: { select: { id: true, resultType: true, specimenTypeId: true, containerTypeId: true } }, result: { select: { id: true } } },
      });
      const missing = items.filter((i) => !i.specimenId && i.test!.resultType !== 'CALCULATED' && !i.test!.specimenTypeId);
      if (missing.length) {
        throw new AppError(422, 'SPECIMEN_TYPE_MISSING', `حدد نوع العينة في دليل التحاليل لـ: ${missing.map((i) => i.nameArSnapshot).join('، ')}.`, { tests: missing.map((i) => i.test!.id) });
      }
      const groups = new Map<string, typeof items>();
      for (const i of items.filter((x) => !x.specimenId && x.test!.resultType !== 'CALCULATED')) {
        const k = `${i.test!.specimenTypeId}|${i.test!.containerTypeId ?? ''}`;
        groups.set(k, [...(groups.get(k) ?? []), i]);
      }
      const { timeZone } = await labClock(db);
      for (const g of groups.values()) {
        const t = g[0]!.test!;
        const s = await db.specimen.create({
          data: { tenantId: p.tenantId, barcode: await newBarcode(db, p.tenantId, timeZone), orderId: id, patientId: o.patientId, specimenTypeId: t.specimenTypeId!, containerTypeId: t.containerTypeId },
          select: { id: true },
        });
        await db.orderItem.updateMany({ where: { id: { in: g.map((i) => i.id) } }, data: { specimenId: s.id } });
        await specimenEvent(db, p.tenantId, { specimenId: s.id, type: 'LABEL_PRINTED', from: null, to: 'PENDING_COLLECTION', actorId: p.userId, branchId: o.branchId });
      }
      const placed = await db.orderItem.findMany({ where: { id: { in: items.map((i) => i.id) } }, select: { id: true, specimenId: true } });
      for (const i of items.filter((x) => !x.result)) {
        await db.result.create({
          data: { tenantId: p.tenantId, orderItemId: i.id, orderId: id, patientId: o.patientId, testId: i.test!.id, specimenId: placed.find((x) => x.id === i.id)!.specimenId },
        });
      }
      if (groups.size) {
        await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'specimen.generate', entityType: 'Order', entityId: id, metadata: { tubes: groups.size }, meta }, db);
      }
      await syncOrder(db, id);
      return this.orderSpecimens(db, id, a);
    });
  }

  @Post('specimens/:id/collect')
  @HttpCode(200)
  @RequirePermission('specimens.collect')
  async collect(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const s = await this.lock(db, id, a);
      if (!can(a, 'specimens.collect', s.order.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تسحب عينات طلبات الفرع ده.');
      if (s.status !== 'PENDING_COLLECTION') throw AppError.conflict('SPECIMEN_STATE', 'العينة دي اتسحبت قبل كده.');
      await db.specimen.update({ where: { id }, data: { status: 'COLLECTED', collectedAt: new Date(), collectedById: p.userId, collectedAtBranchId: s.order.branchId } });
      await specimenEvent(db, p.tenantId, { specimenId: id, type: 'COLLECTED', from: s.status, to: 'COLLECTED', actorId: p.userId, branchId: s.order.branchId });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'specimen.collect', entityType: 'Specimen', entityId: id, meta }, db);
      await syncOrder(db, s.orderId);
      return this.orderSpecimens(db, s.orderId, a);
    });
  }

  /** Scanning a tube at the lab. The receiving branch may differ from the ordering one (a central lab). */
  @Post('specimens/receive')
  @HttpCode(200)
  @RequirePermission('specimens.receive')
  async receive(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(ReceiveBody)) b: z.output<typeof ReceiveBody>, @Meta() meta: RequestMeta) {
    if (!can(a, 'specimens.receive', b.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تستلم عينات في الفرع ده.');
    return this.db.tx(p.tenantId, async (db) => {
      const found = await db.specimen.findUnique({ where: { tenantId_barcode: { tenantId: p.tenantId, barcode: b.barcode } }, select: { id: true } });
      if (!found) throw AppError.notFound('SPECIMEN_NOT_FOUND', 'مفيش عينة بالباركود ده.');
      if (!(await db.branch.count({ where: { id: b.branchId, isActive: true } }))) throw AppError.badRequest('BRANCH_INACTIVE', 'الفرع ده مش شغال.');
      const s = await this.lock(db, found.id, a, true);
      if (s.status === 'PENDING_COLLECTION') throw AppError.conflict('NOT_COLLECTED', 'العينة دي لسه متسحبتش.');
      if (s.status === 'REJECTED') throw AppError.conflict('SPECIMEN_REJECTED', 'العينة دي مرفوضة. استخدم عينة إعادة السحب.');
      if (AT_LAB.includes(s.status)) throw AppError.conflict('ALREADY_RECEIVED', 'العينة دي اتسلمت قبل كده.');
      await db.specimen.update({ where: { id: s.id }, data: { status: 'RECEIVED', receivedAt: new Date(), receivedById: p.userId, receivedAtBranchId: b.branchId } });
      await specimenEvent(db, p.tenantId, { specimenId: s.id, type: 'RECEIVED', from: s.status, to: 'RECEIVED', actorId: p.userId, branchId: b.branchId });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'specimen.receive', entityType: 'Specimen', entityId: s.id, metadata: { branchId: b.branchId }, meta }, db);
      await syncOrder(db, s.orderId);
      const row = await db.specimen.findUniqueOrThrow({
        where: { id: s.id },
        select: { ...specimenSelect, order: { select: { id: true, orderNo: true, priority: true } }, patient: { select: { id: true, patientNo: true, fullNameAr: true } } },
      });
      return specimenOut(row);
    });
  }

  /**
   * Rejects a tube with the lab's reason. When the reason calls for it, a new tube with a new barcode takes
   * over its tests and waits for collection. Not possible once any of its results is approved.
   */
  @Post('specimens/:id/reject')
  @HttpCode(200)
  @RequirePermission('specimens.reject')
  async reject(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RejectBody)) b: z.output<typeof RejectBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const s = await this.lock(db, id, a, true);
      const where = s.receivedAtBranchId ?? s.order.branchId;
      if (!can(a, 'specimens.reject', where)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك ترفض عينات في الفرع ده.');
      if (s.status !== 'COLLECTED' && !AT_LAB.includes(s.status)) throw AppError.conflict('SPECIMEN_STATE', s.status === 'REJECTED' ? 'العينة مرفوضة قبل كده.' : 'العينة لسه متسحبتش.');
      const reason = await db.rejectionReason.findUnique({ where: { id: b.reasonId }, select: { id: true, isActive: true, requiresRecollection: true, nameAr: true } });
      if (!reason?.isActive) throw AppError.badRequest('REASON_INVALID', 'اختار سبب رفض من القايمة.');
      if (await db.result.count({ where: { specimenId: id, status: { in: ['APPROVED', 'RELEASED', 'AMENDED'] } } })) {
        throw AppError.conflict('SPECIMEN_HAS_RESULTS', 'فيه نتايج معتمدة على العينة دي. مينفعش ترفضها.');
      }
      await db.specimen.update({ where: { id }, data: { status: 'REJECTED', rejectedAt: new Date(), rejectedById: p.userId, rejectionReasonId: reason.id, rejectionNote: b.note } });
      await specimenEvent(db, p.tenantId, { specimenId: id, type: 'REJECTED', from: s.status, to: 'REJECTED', actorId: p.userId, branchId: where, note: b.note ?? reason.nameAr });
      // values typed on a rejected tube are not results; their history stays in the versions
      await db.result.updateMany({
        where: { specimenId: id, status: { in: ['ENTERED', 'TECHNICALLY_REVIEWED'] } },
        data: { status: 'PENDING', valueNumeric: null, valueText: null, optionId: null, flag: null, isCritical: false, referenceRangeId: null, refLow: null, refHigh: null, refText: null },
      });
      const recollection = reason.requiresRecollection ? await this.recollect(db, p, s) : null;
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'specimen.reject', entityType: 'Specimen', entityId: id, metadata: { reasonId: reason.id, recollection }, meta }, db);
      await syncOrder(db, s.orderId);
      return this.orderSpecimens(db, s.orderId, a);
    });
  }

  /** Asks for a new tube for a rejected one whose reason did not ask for it at the time. */
  @Post('specimens/:id/recollect')
  @HttpCode(200)
  @RequirePermission('specimens.reject')
  async requestRecollection(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const s = await this.lock(db, id, a, true);
      if (!can(a, 'specimens.reject', s.receivedAtBranchId ?? s.order.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تطلب إعادة سحب في الفرع ده.');
      if (s.status !== 'REJECTED') throw AppError.conflict('SPECIMEN_STATE', 'إعادة السحب بتتطلب للعينات المرفوضة بس.');
      if (await db.specimen.count({ where: { recollectionOfId: id } })) throw AppError.conflict('RECOLLECTION_EXISTS', 'اتطلبت إعادة سحب للعينة دي قبل كده.');
      const n = await this.recollect(db, p, s);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'specimen.recollect', entityType: 'Specimen', entityId: id, metadata: { recollection: n }, meta }, db);
      await syncOrder(db, s.orderId);
      return this.orderSpecimens(db, s.orderId, a);
    });
  }

  private async recollect(db: TenantClient, p: StaffPrincipal, s: { id: string; orderId: string; patientId: string; specimenTypeId: string; containerTypeId: string | null; order: { branchId: string } }) {
    const { timeZone } = await labClock(db);
    const n = await db.specimen.create({
      data: { tenantId: p.tenantId, barcode: await newBarcode(db, p.tenantId, timeZone), orderId: s.orderId, patientId: s.patientId, specimenTypeId: s.specimenTypeId, containerTypeId: s.containerTypeId, recollectionOfId: s.id },
      select: { id: true, barcode: true },
    });
    await db.orderItem.updateMany({ where: { specimenId: s.id, status: { not: 'CANCELLED' } }, data: { specimenId: n.id } });
    await db.result.updateMany({ where: { specimenId: s.id, status: 'PENDING' }, data: { specimenId: n.id } });
    await specimenEvent(db, p.tenantId, { specimenId: s.id, type: 'RECOLLECTION_REQUESTED', from: 'REJECTED', to: 'REJECTED', actorId: p.userId, note: n.barcode });
    await specimenEvent(db, p.tenantId, { specimenId: n.id, type: 'LABEL_PRINTED', from: null, to: 'PENDING_COLLECTION', actorId: p.userId, branchId: s.order.branchId });
    return n.barcode;
  }

  /** Locks the specimen row; 404 unless the reader may see it (`anyBranch`: receiving staff may act on tubes from other branches). */
  private async lock(db: TenantClient, id: string, a: Access, anyBranch = false) {
    await db.$queryRaw`SELECT 1 FROM "Specimen" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const s = await db.specimen.findUnique({
      where: { id },
      select: { id: true, status: true, orderId: true, patientId: true, specimenTypeId: true, containerTypeId: true, receivedAtBranchId: true, order: { select: { branchId: true, status: true } } },
    });
    const visible = s && (anyBranch || can(a, 'specimens.read', s.order.branchId) || (s.receivedAtBranchId && can(a, 'specimens.read', s.receivedAtBranchId)));
    if (!s || !visible) throw AppError.notFound();
    if (s.order.status === 'CANCELLED') throw AppError.conflict('ORDER_CANCELLED', 'الطلب ده ملغي.');
    return s;
  }

  private async orderSpecimens(db: TenantClient, orderId: string, a: Access) {
    const o = await db.order.findUnique({
      where: { id: orderId },
      select: {
        id: true, orderNo: true, status: true, priority: true, branchId: true, createdAt: true, clinicalNotes: true,
        branch: { select: { id: true, nameAr: true } },
        patient: { select: { id: true, patientNo: true, fullNameAr: true, fullNameEn: true, sex: true, birthDate: true } },
        orderItems: { where: { testId: { not: null }, status: { not: 'CANCELLED' }, specimenId: null }, select: { id: true, nameArSnapshot: true, test: { select: { resultType: true } } } },
      },
    });
    if (!o || !(await canSeeOrder(db, a, 'specimens.read', o))) throw AppError.notFound();
    const specimens = await db.specimen.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
      select: { ...specimenSelect, specimenEvents: { orderBy: { at: 'asc' }, select: { id: true, type: true, toStatus: true, at: true, note: true, actorId: true } } },
    });
    const actors = new Map(
      (await db.user.findMany({ where: { id: { in: [...new Set(specimens.flatMap((s) => s.specimenEvents.map((e) => e.actorId)).filter((x): x is string => !!x))] } }, select: { id: true, fullNameAr: true } })).map((u) => [u.id, u.fullNameAr]),
    );
    const { orderItems, patient, ...order } = o;
    return {
      order: { ...order, patient: { ...patient, birthDate: patient.birthDate?.toISOString().slice(0, 10) ?? null } },
      /** tests still waiting to be grouped into a tube (calculated tests never need one) */
      ungrouped: orderItems.filter((i) => i.test?.resultType !== 'CALCULATED').map((i) => ({ itemId: i.id, nameAr: i.nameArSnapshot })),
      specimens: specimens.map(({ specimenEvents, ...s }) => ({
        ...specimenOut(s as SpecimenRow),
        events: specimenEvents.map(({ actorId, ...e }) => ({ ...e, actor: actorId ? (actors.get(actorId) ?? null) : null })),
      })),
    };
  }
}

function taken(e: unknown): never {
  if (typeof e === 'object' && e && 'code' in e && (e as { code: string }).code === 'P2002') throw AppError.conflict('CODE_TAKEN', 'فيه سبب رفض تاني بنفس الكود.');
  throw e;
}
