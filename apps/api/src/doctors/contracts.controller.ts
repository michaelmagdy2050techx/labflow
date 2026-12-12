import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Amount, money } from '../common/money.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { FileStore } from '../files/file-store.service.js';
import { labClock, nextNumber } from '../finance/numbering.js';
import { Prisma } from '../generated/prisma/client.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { addDays, dateOf, day, isoDay, localDate, optText, text } from './fields.js';

const READ = 'doctors.contracts.read';
const MANAGE = 'doctors.contracts.manage';
const APPROVE_PAY = 'finance.expenses.approve';
const MAX_DOCUMENTS = 20;
const EXPIRING_DAYS = 30;
/** Traceable ways to pay a doctor; cash and card are deliberately not offered. */
const PAY_METHODS = ['BANK_TRANSFER', 'INSTAPAY', 'MOBILE_WALLET'] as const;

const ContractFields = {
  doctorId: z.uuid(),
  type: z.enum(['CONSULTING_SERVICES', 'QUALITY_ADVISORY', 'TRAINING_SERVICES', 'OTHER_DOCUMENTED_SERVICES']),
  serviceDescription: text(2000, 20, 'اوصف الخدمات المتفق عليها بالتفصيل (20 حرف على الأقل)'),
  startDate: day,
  endDate: day.nullable().optional().transform((v) => v ?? null),
  fixedFeeAmount: Amount.refine((v) => new Decimal(v).gt(0), 'الأتعاب لازم تكون مبلغ أكبر من صفر'),
  feeBasis: z.enum(['PER_MONTH', 'PER_SESSION', 'PER_DELIVERABLE']),
};
const datesInOrder = (b: { startDate?: string; endDate?: string | null }) => !b.startDate || !b.endDate || b.endDate >= b.startDate;
const ContractBody = z.object(ContractFields).strict().refine(datesInOrder, { message: 'نهاية العقد قبل بدايته', path: ['endDate'] });
const ContractPatch = z
  .object(ContractFields)
  .omit({ doctorId: true })
  .partial()
  .strict()
  .refine(datesInOrder, { message: 'نهاية العقد قبل بدايته', path: ['endDate'] });
const ContractsQuery = z.object({
  status: z.enum(['DRAFT', 'ACTIVE', 'EXPIRING', 'EXPIRED', 'TERMINATED']).optional(),
  doctorId: z.uuid().optional(),
});
const DocumentQuery = z.object({ title: z.string().trim().max(120).optional() });
const TerminateBody = z.object({ reason: text(300, 3, 'اكتب سبب إنهاء العقد') }).strict();

const PaymentBody = z
  .object({
    contractId: z.uuid(),
    serviceDescription: text(1000, 5, 'اوصف الخدمة اللي اتقدمت'),
    servicePeriodStart: day,
    servicePeriodEnd: day,
    units: z.number().int().min(1).max(120).default(1),
    supplierInvoiceNo: text(60, 1, 'اكتب رقم فاتورة الدكتور'),
    amount: Amount.refine((v) => new Decimal(v).gt(0), 'المبلغ لازم يكون أكبر من صفر'),
    invoiceFileId: z.uuid(),
  })
  .strict()
  .refine((b) => b.servicePeriodEnd >= b.servicePeriodStart, { message: 'نهاية الفترة قبل بدايتها', path: ['servicePeriodEnd'] });
const PaymentsQuery = z.object({
  status: z.enum(['SUBMITTED', 'APPROVED', 'REJECTED', 'PAID']).optional(),
  contractId: z.uuid().optional(),
  doctorId: z.uuid().optional(),
});
const RejectBody = z.object({ reason: text(300, 3, 'اكتب سبب الرفض') }).strict();
const PayBody = z.object({ method: z.enum(PAY_METHODS), reference: text(80, 3, 'اكتب رقم التحويل') }).strict();

const person = { select: { id: true, fullNameAr: true } } as const;
const contractSelect = {
  id: true, contractNo: true, type: true, serviceDescription: true, status: true, startDate: true, endDate: true,
  fixedFeeAmount: true, feeCurrency: true, feeBasis: true, approvedAt: true, terminatedAt: true, terminationReason: true, createdAt: true,
  doctor: { select: { id: true, doctorNo: true, fullNameAr: true, specialty: true, isActive: true } },
  createdBy: person,
  approvedBy: person,
  terminatedBy: person,
  _count: { select: { doctorContractDocuments: true } },
} satisfies Prisma.DoctorContractSelect;
type ContractRow = Prisma.DoctorContractGetPayload<{ select: typeof contractSelect }>;

const paymentSelect = {
  id: true, paymentNo: true, contractId: true, serviceDescription: true, servicePeriodStart: true, servicePeriodEnd: true, units: true,
  supplierInvoiceNo: true, amount: true, currency: true, status: true, approvedAt: true, rejectionReason: true, paidAt: true,
  paymentMethod: true, paymentReference: true, createdAt: true,
  contract: { select: { id: true, contractNo: true, type: true, feeBasis: true, fixedFeeAmount: true, doctor: { select: { id: true, doctorNo: true, fullNameAr: true } } } },
  invoiceFile: { select: { fileName: true, mime: true, sizeBytes: true } },
  createdBy: person,
  approvedBy: person,
  paidBy: person,
} satisfies Prisma.DoctorServicePaymentSelect;
type PaymentRow = Prisma.DoctorServicePaymentGetPayload<{ select: typeof paymentSelect }>;

type Effective = 'DRAFT' | 'UPCOMING' | 'ACTIVE' | 'EXPIRED' | 'TERMINATED';

/** What a contract is today: an approved contract runs from its start to its end date (lab time zone). */
function effective(c: { status: string; startDate: Date; endDate: Date | null }, today: string): { status: Effective; expiresInDays: number | null } {
  if (c.status === 'DRAFT') return { status: 'DRAFT', expiresInDays: null };
  if (c.status === 'TERMINATED') return { status: 'TERMINATED', expiresInDays: null };
  const end = c.endDate ? isoDay(c.endDate) : null;
  if (c.status === 'EXPIRED' || (end && end < today)) return { status: 'EXPIRED', expiresInDays: null };
  const left = end ? Math.round((dateOf(end).getTime() - dateOf(today).getTime()) / 86_400_000) : null;
  return { status: isoDay(c.startDate) > today ? 'UPCOMING' : 'ACTIVE', expiresInDays: left };
}

const contractOut = ({ startDate, endDate, fixedFeeAmount, _count, ...c }: ContractRow, today: string) => {
  const e = effective({ status: c.status, startDate, endDate }, today);
  return {
    ...c,
    status: e.status,
    expiresInDays: e.expiresInDays,
    expiringSoon: e.status === 'ACTIVE' && e.expiresInDays !== null && e.expiresInDays <= EXPIRING_DAYS,
    startDate: isoDay(startDate),
    endDate: endDate ? isoDay(endDate) : null,
    fixedFeeAmount: money(fixedFeeAmount.toString()),
    documents: _count.doctorContractDocuments,
  };
};

const paymentOut = ({ amount, servicePeriodStart, servicePeriodEnd, invoiceFile, contract, ...x }: PaymentRow) => ({
  ...x,
  amount: money(amount.toString()),
  servicePeriodStart: isoDay(servicePeriodStart),
  servicePeriodEnd: isoDay(servicePeriodEnd),
  contract: { ...contract, fixedFeeAmount: money(contract.fixedFeeAmount.toString()) },
  invoice: { fileName: invoiceFile.fileName, mime: invoiceFile.mime, sizeBytes: Number(invoiceFile.sizeBytes) },
});

/** Contracts and payments belong to the whole lab, so a role limited to some branches cannot act on them. */
function labWide(a: Access, ...perms: string[]) {
  if (!perms.some((k) => branchesWith(a, k) === 'all')) {
    throw AppError.forbidden('OUT_OF_SCOPE', 'عقود الأطباء ومدفوعاتهم على مستوى المعمل كله، ومحتاجة صلاحية على كل الفروع.');
  }
}

/** Calendar months a period touches: 2026-11-01..2026-11-30 is 1, 2026-11-15..2026-12-14 is 2. */
const monthsTouched = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;

const download = (res: Response, f: { bytes: Buffer; mime: string; fileName: string }, name: string) => {
  res.set({
    'Content-Type': f.mime,
    'Content-Length': String(f.bytes.length),
    'Content-Disposition': `inline; filename="${name}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(f.bytes);
};

/**
 * Contracts with doctors for separately documented services (consulting, quality advice, training…) and the
 * payments made under them (docs/01 §6.9):
 *
 * - a contract states the services and a fixed fee per month, session or deliverable. There is no percentage and no
 *   basis tied to patients, orders or revenue anywhere in the data model;
 * - a draft becomes active only when a second person approves it, after the signed contract is uploaded;
 * - a payment needs an active contract, the doctor's invoice document, a service period inside the contract, and an
 *   amount within the agreed fee; a different person approves it, and it is paid by a traceable transfer.
 *
 * Nothing here reads orders, patients or referral figures.
 */
@ApiTags('doctors')
@TenantRoute()
@Controller('v1')
export class DoctorContractsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly files: FileStore,
  ) {}

  // ---------------------------------------------------------------- contracts

  @Get('doctor-contracts')
  @RequirePermission(READ, MANAGE)
  async contracts(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(ContractsQuery)) q: z.output<typeof ContractsQuery>) {
    labWide(a, READ, MANAGE);
    return this.db.read(p.tenantId, async (db) => {
      const today = await todayOf(db);
      const t = dateOf(today);
      const byStatus: Record<string, Prisma.DoctorContractWhereInput> = {
        DRAFT: { status: 'DRAFT' },
        ACTIVE: { status: 'ACTIVE', OR: [{ endDate: null }, { endDate: { gte: t } }] },
        EXPIRING: { status: 'ACTIVE', endDate: { gte: t, lte: dateOf(addDays(today, EXPIRING_DAYS)) } },
        EXPIRED: { OR: [{ status: 'EXPIRED' }, { status: 'ACTIVE', endDate: { lt: t } }] },
        TERMINATED: { status: 'TERMINATED' },
      };
      const rows = await db.doctorContract.findMany({
        where: { ...(q.status ? byStatus[q.status] : {}), ...(q.doctorId ? { doctorId: q.doctorId } : {}) },
        orderBy: [{ createdAt: 'desc' }],
        take: 500,
        select: contractSelect,
      });
      const sums = await db.doctorServicePayment.groupBy({ by: ['contractId', 'status'], where: { contractId: { in: rows.map((r) => r.id) } }, _sum: { amount: true } });
      const sumOf = (id: string, st: string) => money(sums.find((g) => g.contractId === id && g.status === st)?._sum.amount?.toString() ?? 0);
      const items = rows.map((r) => ({ ...contractOut(r, today), payments: { submitted: sumOf(r.id, 'SUBMITTED'), approved: sumOf(r.id, 'APPROVED'), paid: sumOf(r.id, 'PAID') } }));
      return { today, items, counts: await counts(db, today) };
    });
  }

  @Get('doctor-contracts/:id')
  @RequirePermission(READ, MANAGE)
  async contract(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    labWide(a, READ, MANAGE);
    return this.db.read(p.tenantId, (db) => this.detail(db, id));
  }

  @Post('doctor-contracts')
  @RequirePermission(MANAGE)
  async create(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(ContractBody)) b: z.output<typeof ContractBody>, @Meta() meta: RequestMeta) {
    labWide(a, MANAGE);
    return this.db.tx(p.tenantId, async (db) => {
      const doctor = await db.doctor.findUnique({ where: { id: b.doctorId }, select: { isActive: true } });
      if (!doctor) throw AppError.badRequest('DOCTOR_INVALID', 'الدكتور مش موجود.');
      if (!doctor.isActive) throw AppError.badRequest('DOCTOR_INACTIVE', 'الدكتور ده موقوف في الدليل.');
      const { timeZone, currency } = await labClock(db);
      if (b.endDate && b.endDate < localDate(new Date(), timeZone)) throw AppError.badRequest('CONTRACT_ENDED', 'تاريخ نهاية العقد عدّى.');
      const contractNo = await nextNumber(db, p.tenantId, 'CTR', timeZone);
      const c = await db.doctorContract.create({
        data: {
          tenantId: p.tenantId, contractNo, doctorId: b.doctorId, type: b.type, serviceDescription: b.serviceDescription,
          startDate: dateOf(b.startDate), endDate: b.endDate ? dateOf(b.endDate) : null, fixedFeeAmount: b.fixedFeeAmount, feeCurrency: currency, feeBasis: b.feeBasis,
          createdById: p.userId,
        },
        select: { id: true },
      });
      await this.audit.record(
        p.tenantId,
        { actorType: 'STAFF', actorId: p.userId, action: 'doctor_contract.create', entityType: 'DoctorContract', entityId: c.id, metadata: { contractNo, doctorId: b.doctorId, type: b.type, fee: b.fixedFeeAmount, feeBasis: b.feeBasis }, meta },
        db,
      );
      return this.detail(db, c.id);
    });
  }

  /** Terms can change only while the contract is a draft; an approved contract is what was signed. */
  @Patch('doctor-contracts/:id')
  @RequirePermission(MANAGE)
  async update(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ContractPatch)) b: z.output<typeof ContractPatch>, @Meta() meta: RequestMeta) {
    labWide(a, MANAGE);
    return this.db.tx(p.tenantId, async (db) => {
      const c = await lockContract(db, id);
      if (c.status !== 'DRAFT') throw AppError.conflict('CONTRACT_LOCKED', 'العقد اتعتمد، ومينفعش تتغير شروطه. اعمل عقد جديد لو الشروط اتغيرت.');
      const start = b.startDate ?? isoDay(c.startDate);
      const end = b.endDate !== undefined ? b.endDate : c.endDate ? isoDay(c.endDate) : null;
      if (end && end < start) throw AppError.badRequest('VALIDATION_FAILED', 'نهاية العقد قبل بدايته.');
      const data: Prisma.DoctorContractUncheckedUpdateInput = {
        ...(b.type ? { type: b.type } : {}),
        ...(b.serviceDescription ? { serviceDescription: b.serviceDescription } : {}),
        ...(b.startDate ? { startDate: dateOf(b.startDate) } : {}),
        ...(b.endDate !== undefined ? { endDate: b.endDate ? dateOf(b.endDate) : null } : {}),
        ...(b.fixedFeeAmount ? { fixedFeeAmount: b.fixedFeeAmount } : {}),
        ...(b.feeBasis ? { feeBasis: b.feeBasis } : {}),
      };
      await db.doctorContract.update({ where: { id }, data });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'doctor_contract.update', entityType: 'DoctorContract', entityId: id, metadata: { fields: Object.keys(data) }, meta }, db);
      return this.detail(db, id);
    });
  }

  /** A draft that will not be signed is removed with its uploaded documents. */
  @Delete('doctor-contracts/:id')
  @RequirePermission(MANAGE)
  async remove(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    labWide(a, MANAGE);
    return this.db.tx(p.tenantId, async (db) => {
      const c = await lockContract(db, id);
      if (c.status !== 'DRAFT') throw AppError.conflict('CONTRACT_LOCKED', 'العقد اتعتمد ومينفعش يتمسح. تقدر تنهيه بسبب.');
      const docs = await db.doctorContractDocument.findMany({ where: { contractId: id }, select: { fileId: true } });
      await db.doctorContractDocument.deleteMany({ where: { contractId: id } });
      for (const d of docs) await this.files.retire(db, d.fileId);
      await db.doctorContract.delete({ where: { id } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'doctor_contract.delete', entityType: 'DoctorContract', entityId: id, metadata: { contractNo: c.contractNo, documents: docs.length }, meta }, db);
      return { deleted: true };
    });
  }

  /** Uploads a contract document (the signed contract, an annex…): the raw PDF or image as the request body. */
  @Post('doctor-contracts/:id/documents')
  @RequirePermission(MANAGE)
  async attach(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(DocumentQuery)) q: z.output<typeof DocumentQuery>,
    @Req() req: Request,
    @Headers('content-type') type: string | undefined,
    @Headers('x-file-name') fileName: string | undefined,
    @Meta() meta: RequestMeta,
  ) {
    labWide(a, MANAGE);
    const upload = { bytes: req.body as Buffer, mime: (type ?? '').split(';')[0]!.trim().toLowerCase(), fileName };
    this.files.validate(upload);
    return this.db.tx(p.tenantId, async (db) => {
      const c = await lockContract(db, id);
      if (c.status === 'TERMINATED') throw AppError.conflict('CONTRACT_LOCKED', 'العقد ده انتهى.');
      if ((await db.doctorContractDocument.count({ where: { contractId: id } })) >= MAX_DOCUMENTS) {
        throw AppError.conflict('TOO_MANY_DOCUMENTS', `أقصى عدد مستندات للعقد ${MAX_DOCUMENTS}.`);
      }
      const fileId = await this.files.put(db, p.tenantId, 'DOCTOR_CONTRACT', upload, p.userId);
      const stored = await db.storedFile.findUniqueOrThrow({ where: { id: fileId }, select: { fileName: true } });
      const title = q.title || stored.fileName.replace(/\.[a-z0-9]{1,5}$/i, '') || 'مستند';
      const d = await db.doctorContractDocument.create({ data: { tenantId: p.tenantId, contractId: id, fileId, title }, select: { id: true } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'doctor_contract.document_add', entityType: 'DoctorContract', entityId: id, metadata: { documentId: d.id, fileId, title, bytes: upload.bytes.length }, meta }, db);
      return this.detail(db, id);
    });
  }

  @Get('doctor-contracts/:id/documents/:documentId')
  @RequirePermission(READ, MANAGE)
  async document(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Param('documentId', ParseUUIDPipe) documentId: string, @Res() res: Response) {
    labWide(a, READ, MANAGE);
    const f = await this.db.read(p.tenantId, async (db) => {
      const d = await db.doctorContractDocument.findFirst({ where: { id: documentId, contractId: id }, select: { fileId: true } });
      if (!d) throw AppError.notFound();
      return this.files.get(db, p.tenantId, d.fileId);
    });
    download(res, f, 'contract-document');
  }

  /** Documents of a draft can be replaced; once approved they are the record of what was signed. */
  @Delete('doctor-contracts/:id/documents/:documentId')
  @RequirePermission(MANAGE)
  async removeDocument(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Param('documentId', ParseUUIDPipe) documentId: string, @Meta() meta: RequestMeta) {
    labWide(a, MANAGE);
    return this.db.tx(p.tenantId, async (db) => {
      const c = await lockContract(db, id);
      const d = await db.doctorContractDocument.findFirst({ where: { id: documentId, contractId: id }, select: { id: true, fileId: true, title: true } });
      if (!d) throw AppError.notFound();
      if (c.status !== 'DRAFT') throw AppError.conflict('CONTRACT_LOCKED', 'مستندات العقد المعتمد مينفعش تتمسح.');
      await db.doctorContractDocument.delete({ where: { id: d.id } });
      await this.files.retire(db, d.fileId);
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'doctor_contract.document_remove', entityType: 'DoctorContract', entityId: id, metadata: { documentId, title: d.title }, meta }, db);
      return this.detail(db, id);
    });
  }

  /** A second person activates the draft, once the signed contract is uploaded. */
  @Post('doctor-contracts/:id/approve')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  async approve(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    labWide(a, MANAGE);
    return this.db.tx(p.tenantId, async (db) => {
      const c = await lockContract(db, id);
      if (c.status !== 'DRAFT') throw AppError.conflict('CONTRACT_DECIDED', 'العقد ده اتعتمد قبل كده.');
      if (c.createdById === p.userId) throw AppError.forbidden('SELF_APPROVAL', 'مينفعش تعتمد عقد انت اللي كتبته. لازم حد تاني.');
      if (!(await db.doctorContractDocument.count({ where: { contractId: id } }))) throw AppError.conflict('CONTRACT_UNDOCUMENTED', 'ارفع نسخة العقد الموقّعة الأول.');
      const doctor = await db.doctor.findUniqueOrThrow({ where: { id: c.doctorId }, select: { isActive: true } });
      if (!doctor.isActive) throw AppError.conflict('DOCTOR_INACTIVE', 'الدكتور ده موقوف في الدليل.');
      const today = await todayOf(db);
      if (c.endDate && isoDay(c.endDate) < today) throw AppError.conflict('CONTRACT_ENDED', 'تاريخ نهاية العقد عدّى. عدّل التاريخ أو اعمل عقد جديد.');
      await db.doctorContract.update({ where: { id }, data: { status: 'ACTIVE', approvedById: p.userId, approvedAt: new Date() } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'doctor_contract.approve', entityType: 'DoctorContract', entityId: id, metadata: { contractNo: c.contractNo }, meta }, db);
      return this.detail(db, id);
    });
  }

  @Post('doctor-contracts/:id/terminate')
  @HttpCode(200)
  @RequirePermission(MANAGE)
  async terminate(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(TerminateBody)) b: z.output<typeof TerminateBody>, @Meta() meta: RequestMeta) {
    labWide(a, MANAGE);
    return this.db.tx(p.tenantId, async (db) => {
      const c = await lockContract(db, id);
      if (c.status === 'DRAFT') throw AppError.conflict('CONTRACT_NOT_ACTIVE', 'العقد لسه مسودة. امسحه بدل ما تنهيه.');
      if (c.status === 'TERMINATED') throw AppError.conflict('CONTRACT_NOT_ACTIVE', 'العقد ده انتهى قبل كده.');
      await db.doctorContract.update({ where: { id }, data: { status: 'TERMINATED', terminatedAt: new Date(), terminatedById: p.userId, terminationReason: b.reason } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'doctor_contract.terminate', entityType: 'DoctorContract', entityId: id, metadata: { contractNo: c.contractNo, reason: b.reason }, meta }, db);
      return this.detail(db, id);
    });
  }

  private async detail(db: TenantClient, id: string) {
    const c = await db.doctorContract.findUnique({ where: { id }, select: contractSelect });
    if (!c) throw AppError.notFound();
    const today = await todayOf(db);
    const documents = await db.doctorContractDocument.findMany({
      where: { contractId: id },
      orderBy: { createdAt: 'asc' },
      select: { id: true, title: true, createdAt: true, file: { select: { fileName: true, mime: true, sizeBytes: true } } },
    });
    const payments = await db.doctorServicePayment.findMany({ where: { contractId: id }, orderBy: { createdAt: 'desc' }, select: paymentSelect });
    const total = (st: string) => money(payments.filter((x) => x.status === st).reduce((s, x) => s.plus(x.amount.toString()), new Decimal(0)));
    return {
      ...contractOut(c, today),
      documents: documents.map(({ file, ...d }) => ({ ...d, fileName: file.fileName, mime: file.mime, sizeBytes: Number(file.sizeBytes) })),
      payments: payments.map(paymentOut),
      totals: { submitted: total('SUBMITTED'), approved: total('APPROVED'), paid: total('PAID') },
    };
  }

  // ---------------------------------------------------------------- service payments

  /** The doctor's invoice comes first (raw PDF or image); the payment is then recorded with the returned file id. */
  @Post('doctor-payments/invoice-files')
  @RequirePermission(MANAGE)
  async invoiceFile(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Req() req: Request,
    @Headers('content-type') type: string | undefined,
    @Headers('x-file-name') fileName: string | undefined,
    @Meta() meta: RequestMeta,
  ) {
    labWide(a, MANAGE);
    const upload = { bytes: req.body as Buffer, mime: (type ?? '').split(';')[0]!.trim().toLowerCase(), fileName };
    this.files.validate(upload);
    return this.db.tx(p.tenantId, async (db) => {
      const fileId = await this.files.put(db, p.tenantId, 'DOCTOR_SERVICE_INVOICE', upload, p.userId);
      const f = await db.storedFile.findUniqueOrThrow({ where: { id: fileId }, select: { fileName: true, mime: true, sizeBytes: true } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'doctor_payment.invoice_upload', entityType: 'StoredFile', entityId: fileId, metadata: { bytes: upload.bytes.length }, meta }, db);
      return { fileId, fileName: f.fileName, mime: f.mime, sizeBytes: Number(f.sizeBytes) };
    });
  }

  @Get('doctor-payments')
  @RequirePermission(READ, MANAGE, APPROVE_PAY)
  async payments(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(PaymentsQuery)) q: z.output<typeof PaymentsQuery>) {
    labWide(a, READ, MANAGE, APPROVE_PAY);
    return this.db.read(p.tenantId, async (db) => {
      const base: Prisma.DoctorServicePaymentWhereInput = {
        ...(q.contractId ? { contractId: q.contractId } : {}),
        ...(q.doctorId ? { contract: { doctorId: q.doctorId } } : {}),
      };
      const rows = await db.doctorServicePayment.findMany({ where: { ...base, ...(q.status ? { status: q.status } : {}) }, orderBy: { createdAt: 'desc' }, take: 300, select: paymentSelect });
      const byStatus = await db.doctorServicePayment.groupBy({ by: ['status'], where: base, _sum: { amount: true }, _count: true });
      return {
        items: rows.map(paymentOut),
        totals: Object.fromEntries(
          (['SUBMITTED', 'APPROVED', 'REJECTED', 'PAID'] as const).map((st) => {
            const g = byStatus.find((x) => x.status === st);
            return [st, { count: g?._count ?? 0, amount: money(g?._sum.amount?.toString() ?? 0) }];
          }),
        ),
      };
    });
  }

  @Get('doctor-payments/:id')
  @RequirePermission(READ, MANAGE, APPROVE_PAY)
  async payment(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    labWide(a, READ, MANAGE, APPROVE_PAY);
    return this.db.read(p.tenantId, async (db) => paymentOut(await findPayment(db, id)));
  }

  @Get('doctor-payments/:id/invoice')
  @RequirePermission(READ, MANAGE, APPROVE_PAY)
  async invoice(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    labWide(a, READ, MANAGE, APPROVE_PAY);
    const f = await this.db.read(p.tenantId, async (db) => {
      const x = await db.doctorServicePayment.findUnique({ where: { id }, select: { invoiceFileId: true } });
      if (!x) throw AppError.notFound();
      return this.files.get(db, p.tenantId, x.invoiceFileId);
    });
    download(res, f, 'doctor-invoice');
  }

  /**
   * Records the doctor's invoice for services under an active contract. The service period must lie inside the
   * contract and be over, and the amount must not exceed the agreed fee times the units invoiced. A monthly fee is
   * billed once per month.
   */
  @Post('doctor-payments')
  @RequirePermission(MANAGE)
  async submit(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(PaymentBody)) b: z.output<typeof PaymentBody>, @Meta() meta: RequestMeta) {
    labWide(a, MANAGE);
    return this.db.tx(p.tenantId, async (db) => {
      const c = await lockContract(db, b.contractId);
      const { timeZone } = await labClock(db);
      const today = localDate(new Date(), timeZone);
      if (c.status === 'DRAFT') throw AppError.conflict('CONTRACT_NOT_ACTIVE', 'العقد لسه مستني اعتماد. مينفعش يتسجل عليه مدفوعات.');
      if (c.status === 'TERMINATED') throw AppError.conflict('CONTRACT_NOT_ACTIVE', 'العقد ده انتهى. مينفعش يتسجل عليه مدفوعات جديدة.');
      const start = isoDay(c.startDate);
      const end = c.endDate ? isoDay(c.endDate) : null;
      if (b.servicePeriodStart < start || (end && b.servicePeriodEnd > end)) {
        throw AppError.badRequest('PERIOD_OUTSIDE_CONTRACT', `فترة الخدمة لازم تكون جوه مدة العقد (${start}${end ? ` لـ ${end}` : ' وبعده'}).`);
      }
      if (b.servicePeriodEnd > today) throw AppError.badRequest('PERIOD_NOT_OVER', 'بيتدفع عن خدمة اتقدمت بالفعل. نهاية الفترة لازم تكون النهارده أو قبله.');
      if (c.feeBasis === 'PER_MONTH') {
        const months = monthsTouched(b.servicePeriodStart, b.servicePeriodEnd);
        if (b.units > months) throw AppError.badRequest('UNITS_EXCEED_PERIOD', `الفترة دي ${months} شهر بس.`, { months });
        const overlap = await db.doctorServicePayment.findFirst({
          where: { contractId: c.id, status: { not: 'REJECTED' }, servicePeriodStart: { lte: dateOf(b.servicePeriodEnd) }, servicePeriodEnd: { gte: dateOf(b.servicePeriodStart) } },
          select: { paymentNo: true },
        });
        if (overlap) throw AppError.conflict('PERIOD_ALREADY_BILLED', `الفترة دي اتسجلت قبل كده (${overlap.paymentNo}).`, { paymentNo: overlap.paymentNo });
      }
      const max = new Decimal(c.fixedFeeAmount.toString()).mul(b.units);
      if (new Decimal(b.amount).gt(max)) {
        throw AppError.badRequest('OVER_CONTRACT_FEE', `المبلغ أكبر من الأتعاب المتفق عليها (${money(max)} لـ ${b.units} ${unitName(c.feeBasis)}).`, { max: money(max) });
      }
      const dup = await db.doctorServicePayment.findFirst({ where: { contractId: c.id, status: { not: 'REJECTED' }, supplierInvoiceNo: { equals: b.supplierInvoiceNo, mode: 'insensitive' } }, select: { paymentNo: true } });
      if (dup) throw AppError.conflict('INVOICE_DUPLICATE', `فاتورة الدكتور دي اتسجلت قبل كده (${dup.paymentNo}).`, { paymentNo: dup.paymentNo });
      const file = await db.storedFile.findUnique({ where: { id: b.invoiceFileId }, select: { purpose: true, uploadedById: true, deletedAt: true, _count: { select: { doctorServicePayments: true } } } });
      if (!file || file.purpose !== 'DOCTOR_SERVICE_INVOICE' || file.uploadedById !== p.userId || file.deletedAt || file._count.doctorServicePayments) {
        throw AppError.badRequest('INVOICE_FILE_INVALID', 'ارفع صورة أو PDF فاتورة الدكتور الأول.');
      }
      const paymentNo = await nextNumber(db, p.tenantId, 'DSP', timeZone);
      const x = await db.doctorServicePayment.create({
        data: {
          tenantId: p.tenantId, paymentNo, contractId: c.id, serviceDescription: b.serviceDescription, servicePeriodStart: dateOf(b.servicePeriodStart), servicePeriodEnd: dateOf(b.servicePeriodEnd),
          units: b.units, supplierInvoiceNo: b.supplierInvoiceNo, invoiceFileId: b.invoiceFileId, amount: b.amount, currency: c.feeCurrency, status: 'SUBMITTED', createdById: p.userId,
        },
        select: paymentSelect,
      });
      await this.audit.record(
        p.tenantId,
        { actorType: 'STAFF', actorId: p.userId, action: 'doctor_payment.submit', entityType: 'DoctorServicePayment', entityId: x.id, metadata: { paymentNo, contractNo: c.contractNo, amount: b.amount, units: b.units }, meta },
        db,
      );
      return paymentOut(x);
    });
  }

  @Post('doctor-payments/:id/approve')
  @HttpCode(200)
  @RequirePermission(APPROVE_PAY)
  async approvePayment(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.decide(p, a, id, meta, { status: 'APPROVED' });
  }

  @Post('doctor-payments/:id/reject')
  @HttpCode(200)
  @RequirePermission(APPROVE_PAY)
  async rejectPayment(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RejectBody)) b: z.output<typeof RejectBody>, @Meta() meta: RequestMeta) {
    return this.decide(p, a, id, meta, { status: 'REJECTED', reason: b.reason });
  }

  private decide(p: StaffPrincipal, a: Access, id: string, meta: RequestMeta, d: { status: 'APPROVED' | 'REJECTED'; reason?: string }) {
    labWide(a, APPROVE_PAY);
    return this.db.tx(p.tenantId, async (db) => {
      await db.$executeRaw`SELECT 1 FROM "DoctorServicePayment" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const x = await findPayment(db, id);
      if (x.status !== 'SUBMITTED') throw AppError.conflict('PAYMENT_DECIDED', 'الطلب ده اتعامل معاه قبل كده.');
      if (x.createdBy.id === p.userId) throw AppError.forbidden('SELF_APPROVAL', 'مينفعش تعتمد أو ترفض حاجة انت اللي سجلتها. لازم حد تاني.');
      const done = await db.doctorServicePayment.update({
        where: { id },
        data: { status: d.status, approvedById: p.userId, approvedAt: new Date(), rejectionReason: d.reason ?? null },
        select: paymentSelect,
      });
      await this.audit.record(
        p.tenantId,
        { actorType: 'STAFF', actorId: p.userId, action: d.status === 'APPROVED' ? 'doctor_payment.approve' : 'doctor_payment.reject', entityType: 'DoctorServicePayment', entityId: id, metadata: { amount: money(x.amount.toString()), reason: d.reason }, meta },
        db,
      );
      return paymentOut(done);
    });
  }

  /** Pays an approved invoice by a traceable transfer, with its reference. */
  @Post('doctor-payments/:id/pay')
  @HttpCode(200)
  @RequirePermission(APPROVE_PAY)
  async pay(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PayBody)) b: z.output<typeof PayBody>, @Meta() meta: RequestMeta) {
    labWide(a, APPROVE_PAY);
    return this.db.tx(p.tenantId, async (db) => {
      await db.$executeRaw`SELECT 1 FROM "DoctorServicePayment" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const x = await findPayment(db, id);
      if (x.status !== 'APPROVED') {
        throw AppError.conflict('PAYMENT_NOT_PAYABLE', x.status === 'PAID' ? 'اتدفع قبل كده.' : x.status === 'SUBMITTED' ? 'لسه مستني اعتماد.' : 'ده مرفوض.');
      }
      const done = await db.doctorServicePayment.update({
        where: { id },
        data: { status: 'PAID', paidAt: new Date(), paidById: p.userId, paymentMethod: b.method, paymentReference: b.reference },
        select: paymentSelect,
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'doctor_payment.pay', entityType: 'DoctorServicePayment', entityId: id, metadata: { amount: money(x.amount.toString()), method: b.method }, meta }, db);
      return paymentOut(done);
    });
  }
}

const unitName = (basis: string) => (basis === 'PER_MONTH' ? 'شهر' : basis === 'PER_SESSION' ? 'جلسة' : 'مخرَج');

async function todayOf(db: TenantClient): Promise<string> {
  const { timeZone } = await labClock(db);
  return localDate(new Date(), timeZone);
}

async function lockContract(db: TenantClient, id: string) {
  await db.$executeRaw`SELECT 1 FROM "DoctorContract" WHERE "id" = ${id}::uuid FOR UPDATE`;
  const c = await db.doctorContract.findUnique({
    where: { id },
    select: { id: true, contractNo: true, doctorId: true, status: true, startDate: true, endDate: true, fixedFeeAmount: true, feeCurrency: true, feeBasis: true, createdById: true },
  });
  if (!c) throw AppError.notFound();
  return c;
}

async function findPayment(db: TenantClient, id: string) {
  const x = await db.doctorServicePayment.findUnique({ where: { id }, select: paymentSelect });
  if (!x) throw AppError.notFound();
  return x;
}

/** What needs someone's attention: drafts to approve, contracts ending soon, invoices to approve or pay. */
async function counts(db: TenantClient, today: string) {
  const t = dateOf(today);
  const drafts = await db.doctorContract.count({ where: { status: 'DRAFT' } });
  const expiring = await db.doctorContract.count({ where: { status: 'ACTIVE', endDate: { gte: t, lte: dateOf(addDays(today, EXPIRING_DAYS)) } } });
  const toApprove = await db.doctorServicePayment.count({ where: { status: 'SUBMITTED' } });
  const toPay = await db.doctorServicePayment.count({ where: { status: 'APPROVED' } });
  return { drafts, expiring, paymentsToApprove: toApprove, paymentsToPay: toPay };
}
