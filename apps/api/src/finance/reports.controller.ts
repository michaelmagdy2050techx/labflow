import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { money } from '../common/money.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { Prisma } from '../generated/prisma/client.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { labClock } from './numbering.js';

const MAX_DAYS = 366;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'التاريخ بصيغة YYYY-MM-DD');
const SummaryQuery = z
  .object({ from: day, to: day, branchId: z.uuid().optional() })
  .refine((q) => q.from <= q.to, { message: 'تاريخ البداية لازم يكون قبل النهاية', path: ['from'] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 < MAX_DAYS, { message: `أقصى مدة للتقرير ${MAX_DAYS} يوم`, path: ['to'] })
  .refine((q) => !Number.isNaN(Date.parse(q.from)) && !Number.isNaN(Date.parse(q.to)), { message: 'تاريخ مش صحيح', path: ['from'] });
const ReceivablesQuery = z.object({ branchId: z.uuid().optional() });

/** Payments that brought money in (later refunds are counted separately, on the day they were paid out). */
const COLLECTED = Prisma.sql`p."status"::text IN ('SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED')`;
/** Invoices still owed or settled; voided ones (cancelled orders) are reported apart. */
const BILLED = Prisma.sql`i."status"::text IN ('ISSUED', 'PARTIALLY_PAID', 'PAID')`;

export type Scope = { all: boolean; ids: string[] };
export type Range = { from: string; to: string; tz: string };

/**
 * Money reports for the lab, in the lab's own time zone: what was billed, what was collected by method,
 * what was refunded, per day, per branch and per cashier, plus what patients still owe. Only branches the
 * caller may see finance for are counted; paid expenses (and, for the whole lab, fees paid to doctors under service
 * contracts) are subtracted for the net after expenses; the tenant is fixed by the session, never by the request.
 *
 * Deliberately absent: revenue by referring doctor. The platform does not compute referral-based payments.
 */
@ApiTags('finance')
@TenantRoute()
@Controller('v1/finance/reports')
export class FinanceReportsController {
  constructor(private readonly db: TenantDb) {}

  @Get('summary')
  @RequirePermission('finance.view')
  async summary(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(SummaryQuery)) q: z.output<typeof SummaryQuery>) {
    const scope = scopeOf(a, q.branchId);
    return this.db.read(p.tenantId, async (db) => {
      const { timeZone, currency } = await labClock(db);
      const r: Range = { from: q.from, to: q.to, tz: timeZone };
      const t = p.tenantId;
      const [pays, refunds, billed, voided, staff, tests, branches, spent, payable] = await Promise.all([
        db.$queryRaw<{ d: string; branchId: string; method: string; n: number; amount: string }[]>`
          SELECT ${localDay(Prisma.sql`p."paidAt"`, r)} AS d, i."branchId" AS "branchId", p."method"::text AS method,
                 count(*)::int AS n, sum(p."amount")::text AS amount
          FROM "Payment" p JOIN "Invoice" i ON i."tenantId" = p."tenantId" AND i."id" = p."invoiceId"
          WHERE p."tenantId" = ${t}::uuid AND ${COLLECTED} AND ${within(Prisma.sql`p."paidAt"`, r)} AND ${inScope(scope)}
          GROUP BY 1, 2, 3`,
        db.$queryRaw<{ d: string; branchId: string; method: string; n: number; amount: string }[]>`
          SELECT ${localDay(Prisma.sql`f."processedAt"`, r)} AS d, i."branchId" AS "branchId", p."method"::text AS method,
                 count(*)::int AS n, sum(f."amount")::text AS amount
          FROM "Refund" f
          JOIN "Payment" p ON p."tenantId" = f."tenantId" AND p."id" = f."paymentId"
          JOIN "Invoice" i ON i."tenantId" = p."tenantId" AND i."id" = p."invoiceId"
          WHERE f."tenantId" = ${t}::uuid AND f."status"::text = 'PROCESSED' AND ${within(Prisma.sql`f."processedAt"`, r)} AND ${inScope(scope)}
          GROUP BY 1, 2, 3`,
        db.$queryRaw<{ d: string; branchId: string; n: number; subtotal: string; discount: string; total: string }[]>`
          SELECT ${localDay(Prisma.sql`i."issuedAt"`, r)} AS d, i."branchId" AS "branchId", count(*)::int AS n,
                 sum(i."subtotal")::text AS subtotal, sum(i."discountTotal")::text AS discount, sum(i."total")::text AS total
          FROM "Invoice" i
          WHERE i."tenantId" = ${t}::uuid AND ${BILLED} AND ${within(Prisma.sql`i."issuedAt"`, r)} AND ${inScope(scope)}
          GROUP BY 1, 2`,
        db.$queryRaw<{ branchId: string; n: number; total: string }[]>`
          SELECT i."branchId" AS "branchId", count(*)::int AS n, sum(i."total")::text AS total
          FROM "Invoice" i
          WHERE i."tenantId" = ${t}::uuid AND i."voidedAt" IS NOT NULL AND ${within(Prisma.sql`i."voidedAt"`, r)} AND ${inScope(scope)}
          GROUP BY 1`,
        db.$queryRaw<{ userId: string | null; name: string | null; method: string; n: number; amount: string }[]>`
          SELECT p."receivedById" AS "userId", u."fullNameAr" AS name, p."method"::text AS method, count(*)::int AS n, sum(p."amount")::text AS amount
          FROM "Payment" p
          JOIN "Invoice" i ON i."tenantId" = p."tenantId" AND i."id" = p."invoiceId"
          LEFT JOIN "User" u ON u."tenantId" = p."tenantId" AND u."id" = p."receivedById"
          WHERE p."tenantId" = ${t}::uuid AND ${COLLECTED} AND ${within(Prisma.sql`p."paidAt"`, r)} AND ${inScope(scope)}
          GROUP BY 1, 2, 3`,
        // Top-level order lines (a package counts once, not its member tests) of orders that were not cancelled.
        db.$queryRaw<{ name: string; kind: string; n: number; gross: string; discount: string }[]>`
          SELECT oi."nameArSnapshot" AS name, CASE WHEN oi."packageId" IS NOT NULL THEN 'PACKAGE' ELSE 'TEST' END AS kind,
                 count(*)::int AS n, sum(oi."unitPrice")::text AS gross, sum(oi."discountAmount")::text AS discount
          FROM "OrderItem" oi
          JOIN "Order" o ON o."tenantId" = oi."tenantId" AND o."id" = oi."orderId"
          WHERE oi."tenantId" = ${t}::uuid AND oi."parentItemId" IS NULL AND oi."status"::text <> 'CANCELLED'
            AND o."status"::text NOT IN ('CANCELLED', 'DRAFT') AND ${within(Prisma.sql`o."createdAt"`, r)}
            AND (${scope.all} OR o."branchId" = ANY(${scope.ids}::uuid[]))
          GROUP BY 1, 2, oi."testId", oi."packageId"
          ORDER BY sum(oi."unitPrice" - oi."discountAmount") DESC
          LIMIT 15`,
        db.branch.findMany({ where: scope.all ? {} : { id: { in: scope.ids } }, select: { id: true, nameAr: true }, orderBy: { createdAt: 'asc' } }),
        // Expenses count when they are paid, on the day of payment.
        db.$queryRaw<{ d: string; branchId: string; categoryId: string; category: string; n: number; amount: string }[]>`
          SELECT ${localDay(Prisma.sql`e."paidAt"`, r)} AS d, e."branchId" AS "branchId", e."categoryId" AS "categoryId", c."nameAr" AS category,
                 count(*)::int AS n, sum(e."amount")::text AS amount
          FROM "Expense" e JOIN "ExpenseCategory" c ON c."tenantId" = e."tenantId" AND c."id" = e."categoryId"
          WHERE e."tenantId" = ${t}::uuid AND e."status"::text = 'PAID' AND ${within(Prisma.sql`e."paidAt"`, r)}
            AND (${scope.all} OR e."branchId" = ANY(${scope.ids}::uuid[]))
          GROUP BY 1, 2, 3, 4`,
        // Approved and not paid yet, as of now (not limited to the period).
        db.expense.aggregate({ where: { status: 'APPROVED', ...(scope.all ? {} : { branchId: { in: scope.ids } }) }, _sum: { amount: true }, _count: true }),
      ]);

      // Fees paid to doctors under service contracts belong to the whole lab, so they count only in the all-branches view.
      const fees = scope.all
        ? await db.$queryRaw<{ d: string; n: number; amount: string }[]>`
            SELECT ${localDay(Prisma.sql`x."paidAt"`, r)} AS d, count(*)::int AS n, sum(x."amount")::text AS amount
            FROM "DoctorServicePayment" x
            WHERE x."tenantId" = ${t}::uuid AND x."status"::text = 'PAID' AND ${within(Prisma.sql`x."paidAt"`, r)}
            GROUP BY 1`
        : null;
      const feesTotal = fees ? sum(fees) : new Decimal(0);

      const methods = group(pays, (x) => x.method);
      const refundMethods = group(refunds, (x) => x.method);
      const collected = sum(pays);
      const refunded = sum(refunds);
      const billedTotal = sumOf(billed, (x) => x.total);
      const spentTotal = sum(spent);

      const days = new Map<string, { date: string; billed: Decimal; invoices: number; collected: Decimal; refunded: Decimal; expenses: Decimal; doctorServices: Decimal }>();
      const dayRow = (d: string) =>
        days.get(d) ??
        days.set(d, { date: d, billed: new Decimal(0), invoices: 0, collected: new Decimal(0), refunded: new Decimal(0), expenses: new Decimal(0), doctorServices: new Decimal(0) }).get(d)!;
      for (const x of billed) {
        const row = dayRow(x.d);
        row.billed = row.billed.plus(x.total);
        row.invoices += x.n;
      }
      for (const x of pays) dayRow(x.d).collected = dayRow(x.d).collected.plus(x.amount);
      for (const x of refunds) dayRow(x.d).refunded = dayRow(x.d).refunded.plus(x.amount);
      for (const x of spent) dayRow(x.d).expenses = dayRow(x.d).expenses.plus(x.amount);
      for (const x of fees ?? []) dayRow(x.d).doctorServices = dayRow(x.d).doctorServices.plus(x.amount);
      const categories = new Map<string, { categoryId: string; nameAr: string; count: number; amount: Decimal }>();
      for (const x of spent) {
        const c = categories.get(x.categoryId) ?? categories.set(x.categoryId, { categoryId: x.categoryId, nameAr: x.category, count: 0, amount: new Decimal(0) }).get(x.categoryId)!;
        c.count += x.n;
        c.amount = c.amount.plus(x.amount);
      }

      const cashiers = new Map<string, { userId: string | null; name: string | null; count: number; amount: Decimal; byMethod: Record<string, string> }>();
      for (const x of staff) {
        const k = x.userId ?? '-';
        const c = cashiers.get(k) ?? cashiers.set(k, { userId: x.userId, name: x.name, count: 0, amount: new Decimal(0), byMethod: {} }).get(k)!;
        c.count += x.n;
        c.amount = c.amount.plus(x.amount);
        c.byMethod[x.method] = money(x.amount);
      }

      return {
        currency,
        timeZone,
        from: q.from,
        to: q.to,
        branchId: q.branchId ?? null,
        totals: {
          billed: money(billedTotal),
          invoices: billed.reduce((n, x) => n + x.n, 0),
          grossBeforeDiscount: money(sumOf(billed, (x) => x.subtotal)),
          discounts: money(sumOf(billed, (x) => x.discount)),
          collected: money(collected),
          payments: pays.reduce((n, x) => n + x.n, 0),
          refunded: money(refunded),
          refunds: refunds.reduce((n, x) => n + x.n, 0),
          net: money(collected.minus(refunded)),
          expenses: money(spentTotal),
          expenseCount: spent.reduce((n, x) => n + x.n, 0),
          /** null when the report covers only some branches: these fees are not tied to a branch */
          doctorServices: fees ? money(feesTotal) : null,
          doctorServiceCount: fees ? fees.reduce((n, x) => n + x.n, 0) : null,
          netAfterExpenses: money(collected.minus(refunded).minus(spentTotal).minus(feesTotal)),
          payable: money(payable._sum.amount?.toString() ?? 0),
          payableCount: payable._count,
          voided: money(sumOf(voided, (x) => x.total)),
          voidedInvoices: voided.reduce((n, x) => n + x.n, 0),
        },
        byMethod: [...new Set([...methods.keys(), ...refundMethods.keys()])].sort().map((m) => {
          const inn = sum(methods.get(m) ?? []);
          const out = sum(refundMethods.get(m) ?? []);
          return { method: m, count: (methods.get(m) ?? []).reduce((n, x) => n + x.n, 0), collected: money(inn), refunded: money(out), net: money(inn.minus(out)) };
        }),
        daily: [...days.values()]
          .sort((x, y) => x.date.localeCompare(y.date))
          .map((d) => ({
            date: d.date, invoices: d.invoices, billed: money(d.billed), collected: money(d.collected), refunded: money(d.refunded),
            net: money(d.collected.minus(d.refunded)), expenses: money(d.expenses), doctorServices: money(d.doctorServices),
            netAfterExpenses: money(d.collected.minus(d.refunded).minus(d.expenses).minus(d.doctorServices)),
          })),
        byCategory: [...categories.values()].sort((x, y) => y.amount.comparedTo(x.amount)).map((c) => ({ ...c, amount: money(c.amount) })),
        byBranch: branches
          .map((b) => {
            const inn = sum(pays.filter((x) => x.branchId === b.id));
            const out = sum(refunds.filter((x) => x.branchId === b.id));
            const exp = sum(spent.filter((x) => x.branchId === b.id));
            return {
              branchId: b.id,
              nameAr: b.nameAr,
              billed: money(sumOf(billed.filter((x) => x.branchId === b.id), (x) => x.total)),
              collected: money(inn),
              refunded: money(out),
              net: money(inn.minus(out)),
              expenses: money(exp),
              netAfterExpenses: money(inn.minus(out).minus(exp)),
            };
          })
          .filter((b) => b.billed !== '0.00' || b.collected !== '0.00' || b.refunded !== '0.00' || b.expenses !== '0.00'),
        byCashier: [...cashiers.values()]
          .sort((x, y) => y.amount.comparedTo(x.amount))
          .map((c) => ({ userId: c.userId, name: c.name, count: c.count, amount: money(c.amount), byMethod: c.byMethod })),
        topItems: tests.map((x) => ({ name: x.name, kind: x.kind, count: x.n, gross: money(x.gross), discount: money(x.discount), net: money(new Decimal(x.gross).minus(x.discount)) })),
      };
    });
  }

  /** Invoices with money still owed, oldest first, with age buckets counted from the issue date. */
  @Get('receivables')
  @RequirePermission('finance.view')
  async receivables(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(ReceivablesQuery)) q: z.output<typeof ReceivablesQuery>) {
    const scope = scopeOf(a, q.branchId);
    return this.db.read(p.tenantId, async (db) => {
      const { currency } = await labClock(db);
      const where = {
        status: { in: ['ISSUED', 'PARTIALLY_PAID'] as ('ISSUED' | 'PARTIALLY_PAID')[] },
        balanceDue: { gt: 0 },
        ...(scope.all ? {} : { branchId: { in: scope.ids } }),
      };
      const [rows, agg] = await Promise.all([
        db.invoice.findMany({
          where,
          orderBy: { issuedAt: 'asc' },
          take: 200,
          select: {
            id: true, invoiceNo: true, total: true, amountPaid: true, balanceDue: true, issuedAt: true,
            branch: { select: { nameAr: true } },
            order: { select: { id: true, orderNo: true } },
            patient: { select: { id: true, fullNameAr: true, patientNo: true, phone: true } },
          },
        }),
        db.invoice.aggregate({ where, _sum: { balanceDue: true }, _count: true }),
      ]);
      const now = Date.now();
      const buckets = [
        { key: '0-7', max: 7, amount: new Decimal(0), count: 0 },
        { key: '8-30', max: 30, amount: new Decimal(0), count: 0 },
        { key: '31-90', max: 90, amount: new Decimal(0), count: 0 },
        { key: '90+', max: Infinity, amount: new Decimal(0), count: 0 },
      ];
      // Buckets are counted over every open invoice, not just the 200 listed.
      const all = await db.invoice.findMany({ where, select: { balanceDue: true, issuedAt: true } });
      for (const x of all) {
        const age = ageDays(x.issuedAt, now);
        const b = buckets.find((k) => age <= k.max)!;
        b.amount = b.amount.plus(x.balanceDue.toString());
        b.count += 1;
      }
      return {
        currency,
        total: money(agg._sum.balanceDue?.toString() ?? 0),
        count: agg._count,
        buckets: buckets.map((b) => ({ key: b.key, count: b.count, amount: money(b.amount) })),
        invoices: rows.map((x) => ({
          id: x.id,
          invoiceNo: x.invoiceNo,
          branch: x.branch.nameAr,
          order: x.order,
          patient: x.patient,
          total: money(x.total.toString()),
          amountPaid: money(x.amountPaid.toString()),
          balanceDue: money(x.balanceDue.toString()),
          issuedAt: x.issuedAt,
          ageDays: ageDays(x.issuedAt, now),
        })),
        truncated: agg._count > rows.length,
      };
    });
  }
}

export function scopeOf(a: Access, branchId?: string): Scope {
  if (branchId) {
    if (!can(a, 'finance.view', branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشوف ماليات الفرع ده.');
    return { all: false, ids: [branchId] };
  }
  const s = branchesWith(a, 'finance.view');
  if (s === 'all') return { all: true, ids: [] };
  if (!s.length) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشوف ماليات أي فرع.');
  return { all: false, ids: s };
}

/** Timestamps are stored as UTC without zone; the range is whole days in the lab's time zone. */
export function within(col: Prisma.Sql, r: Range): Prisma.Sql {
  return Prisma.sql`${col} >= ((${r.from}::date)::timestamp AT TIME ZONE ${r.tz}) AT TIME ZONE 'UTC'
    AND ${col} < (((${r.to}::date) + 1)::timestamp AT TIME ZONE ${r.tz}) AT TIME ZONE 'UTC'`;
}

export function localDay(col: Prisma.Sql, r: Range): Prisma.Sql {
  return Prisma.sql`to_char((${col} AT TIME ZONE 'UTC') AT TIME ZONE ${r.tz}, 'YYYY-MM-DD')`;
}

function inScope(s: Scope): Prisma.Sql {
  return Prisma.sql`(${s.all} OR i."branchId" = ANY(${s.ids}::uuid[]))`;
}

function group<T>(rows: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of rows) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
}

const sum = (rows: { amount: string }[]) => sumOf(rows, (x) => x.amount);
const sumOf = <T>(rows: T[], f: (x: T) => string) => rows.reduce((s, x) => s.plus(f(x) ?? 0), new Decimal(0));
const ageDays = (at: Date | null, now: number) => (at ? Math.max(0, Math.floor((now - at.getTime()) / 86_400_000)) : 0);

