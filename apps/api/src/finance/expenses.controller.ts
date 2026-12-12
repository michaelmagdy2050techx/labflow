import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Amount, money } from '../common/money.js';
import { PageQuery } from '../common/pagination.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { FileStore } from '../files/file-store.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { assertFreshMfa, CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { drawerTotals } from './cash.controller.js';
import { labClock, nextNumber } from './numbering.js';

const SUBMIT = 'finance.expenses.submit';
const APPROVE = 'finance.expenses.approve';
const SUPPLIERS = ['finance.suppliers', 'inventory.suppliers'] as const;

const text = (max: number) => z.string().trim().min(1, 'مطلوب').max(max);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'التاريخ بصيغة YYYY-MM-DD').refine((v) => !Number.isNaN(Date.parse(v)), 'تاريخ مش صحيح');

const CategoryBody = z.object({ nameAr: text(80), nameEn: optText(80) }).strict();
const CategoryPatch = z.object({ nameAr: text(80).optional(), nameEn: optText(80), isActive: z.boolean().optional() }).strict();
const SupplierBody = z
  .object({
    name: text(120),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 -]{6,20}$/, 'رقم تليفون مش صحيح')
      .nullable()
      .optional()
      .transform((v) => v || null),
    email: z.email('إيميل مش صحيح').nullable().optional().or(z.literal('').transform(() => null)),
    taxNumber: optText(40),
    address: optText(300),
  })
  .strict();
const SupplierPatch = SupplierBody.partial().extend({ isActive: z.boolean().optional() }).strict();
const SuppliersQuery = z.object({ q: z.string().trim().max(80).optional(), active: z.enum(['1', '0', 'all']).default('1') });

const ExpenseBody = z
  .object({
    branchId: z.uuid(),
    categoryId: z.uuid(),
    supplierId: z.uuid().nullable().optional().default(null),
    description: text(300),
    amount: Amount.refine((v) => new Decimal(v).gt(0), 'المبلغ لازم يكون أكبر من صفر'),
    incurredOn: day,
  })
  .strict();
const ListQuery = PageQuery.extend({
  status: z.enum(['SUBMITTED', 'APPROVED', 'REJECTED', 'PAID']).optional(),
  branchId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
  supplierId: z.uuid().optional(),
  from: day.optional(),
  to: day.optional(),
});
const RejectBody = z.object({ reason: text(300) }).strict();
const PayBody = z
  .object({
    method: z.enum(['CASH', 'CARD', 'MOBILE_WALLET', 'BANK_TRANSFER', 'INSTAPAY']),
    reference: optText(80),
  })
  .strict()
  .refine((b) => b.method === 'CASH' || !!b.reference, { message: 'اكتب رقم العملية أو التحويل', path: ['reference'] });

const person = { select: { id: true, fullNameAr: true } } as const;
const expenseSelect = {
  id: true, expenseNo: true, branchId: true, description: true, amount: true, currency: true, status: true, incurredOn: true,
  createdAt: true, approvedAt: true, rejectionReason: true, paidAt: true, paymentMethod: true, paymentReference: true, cashSessionId: true,
  receiptFileId: true,
  branch: { select: { id: true, nameAr: true } },
  category: { select: { id: true, nameAr: true } },
  supplier: { select: { id: true, name: true } },
  createdBy: person,
  approvedBy: person,
  paidBy: person,
  receiptFile: { select: { mime: true, fileName: true, sizeBytes: true } },
  purchaseOrder: { select: { id: true, poNo: true } },
} satisfies Prisma.ExpenseSelect;
type ExpenseRow = Prisma.ExpenseGetPayload<{ select: typeof expenseSelect }>;

const out = ({ amount, incurredOn, receiptFile, receiptFileId, ...e }: ExpenseRow) => ({
  ...e,
  amount: money(amount.toString()),
  incurredOn: incurredOn.toISOString().slice(0, 10),
  receipt: receiptFileId && receiptFile ? { mime: receiptFile.mime, fileName: receiptFile.fileName, sizeBytes: Number(receiptFile.sizeBytes) } : null,
});

/** Branches where the caller works with expenses at all (submits or approves). */
function expenseBranches(a: Access): 'all' | string[] {
  const s = branchesWith(a, SUBMIT);
  const p = branchesWith(a, APPROVE);
  if (s === 'all' || p === 'all') return 'all';
  return [...new Set([...s, ...p])];
}
const seesExpense = (a: Access, branchId: string) => can(a, SUBMIT, branchId) || can(a, APPROVE, branchId);

/**
 * Lab expenses with a two-person rule: one person records the expense (with its receipt), a different
 * person with `finance.expenses.approve` approves or rejects it, and only approved expenses are paid.
 * Cash is paid out of the branch's open drawer and lowers the cash expected at closing. Suppliers are the
 * lab's vendors; their statement is the expenses recorded against them.
 */
@ApiTags('finance')
@TenantRoute()
@Controller('v1')
export class ExpensesController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly files: FileStore,
  ) {}

  // ---------------------------------------------------------------- categories

  @Get('expense-categories')
  @RequirePermission(SUBMIT, APPROVE)
  async categories(@CurrentStaff() p: StaffPrincipal) {
    return this.db.read(p.tenantId, (db) => db.expenseCategory.findMany({ orderBy: [{ isActive: 'desc' }, { nameAr: 'asc' }], select: { id: true, nameAr: true, nameEn: true, isActive: true } }));
  }

  @Post('expense-categories')
  @RequirePermission(APPROVE)
  async createCategory(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(CategoryBody)) b: z.output<typeof CategoryBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      await uniqueCategory(db, b.nameAr);
      const c = await db.expenseCategory.create({ data: { tenantId: p.tenantId, nameAr: b.nameAr, nameEn: b.nameEn ?? b.nameAr }, select: { id: true, nameAr: true, nameEn: true, isActive: true } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'expense_category.create', entityType: 'ExpenseCategory', entityId: c.id, metadata: { nameAr: c.nameAr }, meta }, db);
      return c;
    });
  }

  @Patch('expense-categories/:id')
  @RequirePermission(APPROVE)
  async updateCategory(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CategoryPatch)) b: z.output<typeof CategoryPatch>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      if (!(await db.expenseCategory.count({ where: { id } }))) throw AppError.notFound();
      if (b.nameAr) await uniqueCategory(db, b.nameAr, id);
      const c = await db.expenseCategory.update({
        where: { id },
        data: { ...(b.nameAr ? { nameAr: b.nameAr } : {}), ...(b.nameEn !== null ? { nameEn: b.nameEn } : {}), ...(b.isActive !== undefined ? { isActive: b.isActive } : {}) },
        select: { id: true, nameAr: true, nameEn: true, isActive: true },
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'expense_category.update', entityType: 'ExpenseCategory', entityId: id, metadata: b, meta }, db);
      return c;
    });
  }

  // ---------------------------------------------------------------- suppliers

  @Get('suppliers')
  @RequirePermission(SUBMIT, APPROVE, ...SUPPLIERS)
  async suppliers(@CurrentStaff() p: StaffPrincipal, @Query(new ZodPipe(SuppliersQuery)) q: z.output<typeof SuppliersQuery>) {
    return this.db.read(p.tenantId, async (db) => {
      const rows = await db.supplier.findMany({
        where: { ...(q.active === 'all' ? {} : { isActive: q.active === '1' }), ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}) },
        orderBy: { name: 'asc' },
        take: 500,
        select: { id: true, name: true, phone: true, email: true, taxNumber: true, address: true, isActive: true, createdAt: true },
      });
      const owed = await db.expense.groupBy({ by: ['supplierId', 'status'], where: { supplierId: { in: rows.map((r) => r.id) }, status: { in: ['SUBMITTED', 'APPROVED', 'PAID'] } }, _sum: { amount: true } });
      const sumOf = (id: string, status: string) => money(owed.find((o) => o.supplierId === id && o.status === status)?._sum.amount?.toString() ?? 0);
      return rows.map((r) => ({ ...r, pending: sumOf(r.id, 'SUBMITTED'), payable: sumOf(r.id, 'APPROVED'), paid: sumOf(r.id, 'PAID') }));
    });
  }

  @Post('suppliers')
  @RequirePermission(...SUPPLIERS)
  async createSupplier(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(SupplierBody)) b: z.output<typeof SupplierBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      await uniqueSupplier(db, b.name);
      const s = await db.supplier.create({ data: { tenantId: p.tenantId, ...b, email: b.email ?? null } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'supplier.create', entityType: 'Supplier', entityId: s.id, metadata: { name: s.name }, meta }, db);
      return s;
    });
  }

  @Patch('suppliers/:id')
  @RequirePermission(...SUPPLIERS)
  async updateSupplier(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SupplierPatch)) b: z.output<typeof SupplierPatch>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      if (!(await db.supplier.count({ where: { id } }))) throw AppError.notFound();
      if (b.name) await uniqueSupplier(db, b.name, id);
      const data = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));
      const s = await db.supplier.update({ where: { id }, data });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'supplier.update', entityType: 'Supplier', entityId: id, metadata: { fields: Object.keys(data) }, meta }, db);
      return s;
    });
  }

  /** A supplier's statement: everything recorded against them in the caller's branches, and what is owed. */
  @Get('suppliers/:id')
  @RequirePermission(SUBMIT, APPROVE, ...SUPPLIERS)
  async supplier(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    const scope = expenseBranches(a);
    return this.db.read(p.tenantId, async (db) => {
      const s = await db.supplier.findUnique({ where: { id } });
      if (!s) throw AppError.notFound();
      const rows = await db.expense.findMany({
        where: { supplierId: id, ...(scope === 'all' ? {} : { branchId: { in: scope } }) },
        orderBy: [{ incurredOn: 'desc' }, { createdAt: 'desc' }],
        take: 300,
        select: expenseSelect,
      });
      const total = (st: string) => money(rows.filter((r) => r.status === st).reduce((x, r) => x.plus(r.amount.toString()), new Decimal(0)));
      return { ...s, pending: total('SUBMITTED'), payable: total('APPROVED'), paid: total('PAID'), expenses: rows.map(out) };
    });
  }

  // ---------------------------------------------------------------- expenses

  @Get('expenses')
  @RequirePermission(SUBMIT, APPROVE)
  async list(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>) {
    if (q.branchId && !seesExpense(a, q.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشوف مصروفات الفرع ده.');
    const scope = expenseBranches(a);
    return this.db.read(p.tenantId, async (db) => {
      const base: Prisma.ExpenseWhereInput = {
        ...(q.branchId ? { branchId: q.branchId } : scope === 'all' ? {} : { branchId: { in: scope } }),
        ...(q.categoryId ? { categoryId: q.categoryId } : {}),
        ...(q.supplierId ? { supplierId: q.supplierId } : {}),
        ...(q.from || q.to ? { incurredOn: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00Z`) } : {}), ...(q.to ? { lte: new Date(`${q.to}T00:00:00Z`) } : {}) } } : {}),
      };
      const where = { ...base, ...(q.status ? { status: q.status } : {}) };
      const [rows, total, byStatus] = await Promise.all([
        db.expense.findMany({ where, orderBy: [{ createdAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: expenseSelect }),
        db.expense.count({ where }),
        db.expense.groupBy({ by: ['status'], where: base, _sum: { amount: true }, _count: true }),
      ]);
      return {
        items: rows.map(out),
        page: q.page,
        pageSize: q.pageSize,
        total,
        totals: Object.fromEntries(
          (['SUBMITTED', 'APPROVED', 'REJECTED', 'PAID'] as const).map((st) => {
            const g = byStatus.find((x) => x.status === st);
            return [st, { count: g?._count ?? 0, amount: money(g?._sum.amount?.toString() ?? 0) }];
          }),
        ),
      };
    });
  }

  @Get('expenses/:id')
  @RequirePermission(SUBMIT, APPROVE)
  async detail(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => out(await visible(db, a, id)));
  }

  @Post('expenses')
  @RequirePermission(SUBMIT)
  async create(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(ExpenseBody)) b: z.output<typeof ExpenseBody>, @Meta() meta: RequestMeta) {
    if (!can(a, SUBMIT, b.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تسجل مصروفات في الفرع ده.');
    return this.db.tx(p.tenantId, async (db) => {
      const { timeZone, currency } = await labClock(db);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
      if (b.incurredOn > today) throw AppError.badRequest('DATE_IN_FUTURE', 'تاريخ المصروف لازم يكون النهارده أو قبله.');
      const [branch, category, supplier] = await Promise.all([
        db.branch.findUnique({ where: { id: b.branchId }, select: { isActive: true } }),
        db.expenseCategory.findUnique({ where: { id: b.categoryId }, select: { isActive: true } }),
        b.supplierId ? db.supplier.findUnique({ where: { id: b.supplierId }, select: { isActive: true } }) : Promise.resolve({ isActive: true }),
      ]);
      if (!branch?.isActive) throw AppError.badRequest('BRANCH_INVALID', 'الفرع مش موجود أو مقفول.');
      if (!category?.isActive) throw AppError.badRequest('CATEGORY_INVALID', 'اختار بند مصروف موجود.');
      if (!supplier?.isActive) throw AppError.badRequest('SUPPLIER_INVALID', 'المورد مش موجود أو موقوف.');
      const expenseNo = await nextNumber(db, p.tenantId, 'EXP', timeZone);
      const e = await db.expense.create({
        data: {
          tenantId: p.tenantId, expenseNo, branchId: b.branchId, categoryId: b.categoryId, supplierId: b.supplierId, description: b.description,
          amount: b.amount, currency, status: 'SUBMITTED', incurredOn: new Date(`${b.incurredOn}T00:00:00Z`), createdById: p.userId,
        },
        select: expenseSelect,
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'expense.submit', entityType: 'Expense', entityId: e.id, metadata: { expenseNo, amount: b.amount, branchId: b.branchId }, meta }, db);
      return out(e);
    });
  }

  /** Attaches (or replaces) the receipt: the raw image/PDF as the request body. Locked once the expense is paid. */
  @Put('expenses/:id/receipt')
  @HttpCode(200)
  @RequirePermission(SUBMIT, APPROVE)
  async attach(
    @CurrentStaff() p: StaffPrincipal,
    @CurrentAccess() a: Access,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Headers('content-type') type: string | undefined,
    @Headers('x-file-name') fileName: string | undefined,
    @Meta() meta: RequestMeta,
  ) {
    const upload = { bytes: req.body as Buffer, mime: (type ?? '').split(';')[0]!.trim().toLowerCase(), fileName };
    this.files.validate(upload);
    return this.db.tx(p.tenantId, async (db) => {
      await lock(db, id);
      const e = await visible(db, a, id);
      if (e.status === 'PAID' || e.status === 'REJECTED') throw AppError.conflict('EXPENSE_LOCKED', 'المصروف ده اتقفل، مينفعش تغيّر إيصاله.');
      if (e.createdBy.id !== p.userId && !can(a, APPROVE, e.branchId)) throw AppError.forbidden('NOT_YOURS', 'اللي سجّل المصروف أو اللي بيعتمده بس هو اللي يرفع الإيصال.');
      const fileId = await this.files.put(db, p.tenantId, 'EXPENSE_RECEIPT', upload, p.userId);
      if (e.receiptFileId) await this.files.retire(db, e.receiptFileId);
      const done = await db.expense.update({ where: { id }, data: { receiptFileId: fileId }, select: expenseSelect });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'expense.receipt', entityType: 'Expense', entityId: id, metadata: { fileId, replaced: e.receiptFileId, bytes: upload.bytes.length }, meta }, db);
      return out(done);
    });
  }

  @Get('expenses/:id/receipt')
  @RequirePermission(SUBMIT, APPROVE)
  async receipt(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const f = await this.db.read(p.tenantId, async (db) => {
      const e = await visible(db, a, id);
      if (!e.receiptFileId) throw AppError.notFound('NO_RECEIPT', 'المصروف ده ملوش إيصال مرفوع.');
      return this.files.get(db, p.tenantId, e.receiptFileId);
    });
    res.set({
      'Content-Type': f.mime,
      'Content-Length': String(f.bytes.length),
      'Content-Disposition': `inline; filename="receipt"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    });
    res.end(f.bytes);
  }

  @Post('expenses/:id/approve')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  async approve(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.decide(p, a, id, meta, { status: 'APPROVED' });
  }

  @Post('expenses/:id/reject')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  async reject(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RejectBody)) b: z.output<typeof RejectBody>, @Meta() meta: RequestMeta) {
    return this.decide(p, a, id, meta, { status: 'REJECTED', reason: b.reason });
  }

  private decide(p: StaffPrincipal, a: Access, id: string, meta: RequestMeta, d: { status: 'APPROVED' | 'REJECTED'; reason?: string }) {
    return this.db.tx(p.tenantId, async (db) => {
      await lock(db, id);
      const e = await visible(db, a, id);
      if (!can(a, APPROVE, e.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تعتمد مصروفات الفرع ده.');
      if (e.status !== 'SUBMITTED') throw AppError.conflict('EXPENSE_DECIDED', 'المصروف ده اتعامل معاه قبل كده.');
      if (e.createdBy.id === p.userId) throw AppError.forbidden('SELF_APPROVAL', 'مينفعش تعتمد أو ترفض مصروف انت اللي سجلته. لازم حد تاني.');
      const done = await db.expense.update({
        where: { id },
        data: { status: d.status, approvedById: p.userId, approvedAt: new Date(), rejectionReason: d.reason ?? null },
        select: expenseSelect,
      });
      await this.audit.record(
        p.tenantId,
        { actorType: 'STAFF', actorId: p.userId, action: d.status === 'APPROVED' ? 'expense.approve' : 'expense.reject', entityType: 'Expense', entityId: id, metadata: { amount: money(e.amount.toString()), reason: d.reason }, meta },
        db,
      );
      return out(done);
    });
  }

  /**
   * Pays an approved expense. Cash comes out of the branch's open drawer (needs `finance.cash` there, and the
   * drawer must hold enough); other methods need the approver permission and a transaction reference.
   */
  @Post('expenses/:id/pay')
  @HttpCode(200)
  @RequirePermission(APPROVE, 'finance.cash')
  async pay(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PayBody)) b: z.output<typeof PayBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      await lock(db, id);
      const e = await visible(db, a, id);
      if (e.status !== 'APPROVED') {
        throw AppError.conflict('EXPENSE_NOT_PAYABLE', e.status === 'PAID' ? 'المصروف ده اتصرف قبل كده.' : e.status === 'SUBMITTED' ? 'المصروف لسه مستني اعتماد.' : 'المصروف ده مرفوض.');
      }
      let cashSessionId: string | null = null;
      if (b.method === 'CASH') {
        if (!can(a, 'finance.cash', e.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'الصرف كاش بيكون من خزنة الفرع، ومش مسموحلك تشتغل عليها.');
        const s = await db.cashSession.findFirst({ where: { branchId: e.branchId, status: 'OPEN' }, select: { id: true } });
        if (!s) throw AppError.conflict('CASH_DRAWER_CLOSED', 'خزنة الفرع مقفولة. افتحها الأول عشان تصرف كاش.');
        await db.$executeRaw`SELECT 1 FROM "CashSession" WHERE "id" = ${s.id}::uuid FOR UPDATE`;
        const session = await db.cashSession.findUniqueOrThrow({ where: { id: s.id }, select: { id: true, branchId: true, openingFloat: true, openedAt: true, closedAt: true } });
        const { expectedCash } = await drawerTotals(db, session);
        if (new Decimal(expectedCash).lt(e.amount.toString())) {
          throw AppError.conflict('INSUFFICIENT_CASH', `الكاش المفروض في الدرج ${expectedCash} بس، أقل من المصروف.`, { expectedCash });
        }
        cashSessionId = s.id;
      } else {
        if (!can(a, APPROVE, e.branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'الصرف بغير الكاش محتاج صلاحية اعتماد المصروفات في الفرع ده.');
        assertFreshMfa(req);
      }
      const done = await db.expense.update({
        where: { id },
        data: { status: 'PAID', paidAt: new Date(), paidById: p.userId, paymentMethod: b.method, paymentReference: b.reference, cashSessionId },
        select: expenseSelect,
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'expense.pay', entityType: 'Expense', entityId: id, metadata: { amount: money(e.amount.toString()), method: b.method, cashSessionId }, meta }, db);
      return out(done);
    });
  }
}

async function lock(db: TenantClient, id: string) {
  await db.$executeRaw`SELECT 1 FROM "Expense" WHERE "id" = ${id}::uuid FOR UPDATE`;
}

async function visible(db: TenantClient, a: Access, id: string): Promise<ExpenseRow> {
  const e = await db.expense.findUnique({ where: { id }, select: expenseSelect });
  if (!e || !seesExpense(a, e.branchId)) throw AppError.notFound();
  return e;
}

async function uniqueCategory(db: TenantClient, nameAr: string, except?: string) {
  if (await db.expenseCategory.count({ where: { nameAr: { equals: nameAr, mode: 'insensitive' }, ...(except ? { id: { not: except } } : {}) } })) {
    throw AppError.conflict('CATEGORY_EXISTS', 'فيه بند مصروف بنفس الاسم.');
  }
}

async function uniqueSupplier(db: TenantClient, name: string, except?: string) {
  if (await db.supplier.count({ where: { name: { equals: name, mode: 'insensitive' }, ...(except ? { id: { not: except } } : {}) } })) {
    throw AppError.conflict('SUPPLIER_EXISTS', 'فيه مورد بنفس الاسم.');
  }
}
