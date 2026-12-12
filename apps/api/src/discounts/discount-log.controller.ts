import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { money } from '../common/money.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { labClock } from '../finance/numbering.js';
import { type Range, type Scope, scopeOf, within } from '../finance/reports.controller.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import type { Access } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';

const MAX_DAYS = 366;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'التاريخ بصيغة YYYY-MM-DD');
const LogQuery = z
  .object({
    from: day,
    to: day,
    branchId: z.uuid().optional(),
    discountId: z.uuid().optional(),
    kind: z.enum(['RULE', 'MANUAL']).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(50),
  })
  .refine((q) => !Number.isNaN(Date.parse(q.from)) && !Number.isNaN(Date.parse(q.to)), { message: 'تاريخ مش صحيح', path: ['from'] })
  .refine((q) => q.from <= q.to, { message: 'تاريخ البداية لازم يكون قبل النهاية', path: ['from'] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 < MAX_DAYS, { message: `أقصى مدة ${MAX_DAYS} يوم`, path: ['to'] });

type Totals = { kind: string; n: number; amount: string | null };
type ByRule = { discountId: string; name: string; code: string | null; n: number; amount: string };
type ByStaff = { userId: string | null; name: string | null; n: number; amount: string; maxPercent: string | null };
type Row = {
  id: string; orderNo: string; createdAt: Date; branchId: string; branchCode: string; branchName: string; createdBy: string | null;
  discountId: string | null; discountName: string | null; discountCode: string | null; discountReason: string | null;
  items: string; travelFee: string; discount: string; total: string;
};

/**
 * Who gave which discount, on which order, in a period (lab time zone): every live order with a discount, totals for
 * each ready-made discount and, for manual discounts, for each staff member with the largest share they gave.
 * Limited to branches the caller may see finance for. Cancelled orders are left out (their invoices are void).
 */
@ApiTags('finance')
@TenantRoute()
@Controller('v1/finance/discounts')
export class DiscountLogController {
  constructor(private readonly db: TenantDb) {}

  @Get()
  @RequirePermission('finance.view')
  async log(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(LogQuery)) q: z.output<typeof LogQuery>) {
    const scope = scopeOf(a, q.branchId);
    return this.db.read(p.tenantId, async (db) => {
      const { timeZone, currency } = await labClock(db);
      const r: Range = { from: q.from, to: q.to, tz: timeZone };
      const base = where(p.tenantId, scope, r);
      const narrow = Prisma.sql`${base}
        ${q.discountId ? Prisma.sql`AND o."discountId" = ${q.discountId}::uuid` : Prisma.empty}
        ${q.kind === 'RULE' ? Prisma.sql`AND o."discountId" IS NOT NULL` : q.kind === 'MANUAL' ? Prisma.sql`AND o."discountId" IS NULL` : Prisma.empty}`;
      const totals = await db.$queryRaw<Totals[]>`
        SELECT CASE WHEN o."discountId" IS NULL THEN 'MANUAL' ELSE 'RULE' END AS kind, count(*)::int AS n, sum(o."discountTotal")::text AS amount
        FROM "Order" o WHERE ${base} GROUP BY 1`;
      const byRule = await db.$queryRaw<ByRule[]>`
        SELECT o."discountId" AS "discountId", d."nameAr" AS name, d."code" AS code, count(*)::int AS n, sum(o."discountTotal")::text AS amount
        FROM "Order" o JOIN "Discount" d ON d."tenantId" = o."tenantId" AND d."id" = o."discountId"
        WHERE ${base} GROUP BY 1, 2, 3 ORDER BY sum(o."discountTotal") DESC`;
      const byStaff = await db.$queryRaw<ByStaff[]>`
        SELECT o."createdById" AS "userId", u."fullNameAr" AS name, count(*)::int AS n, sum(o."discountTotal")::text AS amount,
               max(o."discountTotal" * 100 / NULLIF(${ITEMS}, 0))::text AS "maxPercent"
        FROM "Order" o LEFT JOIN "User" u ON u."id" = o."createdById"
        WHERE ${base} AND o."discountId" IS NULL GROUP BY 1, 2 ORDER BY sum(o."discountTotal") DESC`;
      const count = (await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "Order" o WHERE ${narrow}`)[0]?.n ?? 0;
      const rows = await db.$queryRaw<Row[]>`
        SELECT o."id", o."orderNo", o."createdAt", o."branchId", b."code" AS "branchCode", b."nameAr" AS "branchName", u."fullNameAr" AS "createdBy",
               o."discountId", o."discountName", o."discountCode", o."discountReason",
               (${ITEMS})::text AS items, (o."subtotal" - ${ITEMS})::text AS "travelFee", o."discountTotal"::text AS discount, o."total"::text AS total
        FROM "Order" o
        JOIN "Branch" b ON b."tenantId" = o."tenantId" AND b."id" = o."branchId"
        LEFT JOIN "User" u ON u."id" = o."createdById"
        WHERE ${narrow}
        ORDER BY o."createdAt" DESC, o."id" DESC
        LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`;

      const of = (k: string) => totals.find((t) => t.kind === k);
      const pct = (part: string, whole: string) => (new Decimal(whole).isZero() ? '0' : new Decimal(part).mul(100).div(whole).toDecimalPlaces(1).toString());
      return {
        from: q.from, to: q.to, currency,
        totals: {
          orders: (of('RULE')?.n ?? 0) + (of('MANUAL')?.n ?? 0),
          amount: money(new Decimal(of('RULE')?.amount ?? 0).plus(of('MANUAL')?.amount ?? 0)),
          rule: { orders: of('RULE')?.n ?? 0, amount: money(of('RULE')?.amount ?? '0') },
          manual: { orders: of('MANUAL')?.n ?? 0, amount: money(of('MANUAL')?.amount ?? '0') },
        },
        byDiscount: byRule.map((x) => ({ discountId: x.discountId, name: x.name, code: x.code, orders: x.n, amount: money(x.amount) })),
        byStaff: byStaff.map((x) => ({
          userId: x.userId, name: x.name, orders: x.n, amount: money(x.amount), maxPercent: x.maxPercent === null ? null : new Decimal(x.maxPercent).toDecimalPlaces(1).toString(),
        })),
        rows: {
          items: rows.map((x) => ({
            orderId: x.id, orderNo: x.orderNo, createdAt: x.createdAt, branch: { id: x.branchId, code: x.branchCode, nameAr: x.branchName }, createdBy: x.createdBy,
            kind: x.discountId ? ('RULE' as const) : ('MANUAL' as const), discountId: x.discountId, name: x.discountName, code: x.discountCode, reason: x.discountReason,
            items: money(x.items), travelFee: money(x.travelFee), discount: money(x.discount), total: money(x.total), percent: pct(x.discount, x.items),
          })),
          page: q.page, pageSize: q.pageSize, total: count,
        },
      };
    });
  }
}

/** What the order's tests and packages cost before the discount (the order subtotal also holds the home-visit fee). */
const ITEMS = Prisma.sql`(SELECT coalesce(sum(i."unitPrice"), 0) FROM "OrderItem" i WHERE i."tenantId" = o."tenantId" AND i."orderId" = o."id" AND i."parentItemId" IS NULL)`;

function where(tenantId: string, s: Scope, r: Range): Prisma.Sql {
  return Prisma.sql`o."tenantId" = ${tenantId}::uuid AND o."status"::text <> 'CANCELLED' AND (o."discountTotal" > 0 OR o."discountId" IS NOT NULL)
    AND ${within(Prisma.sql`o."createdAt"`, r)} AND (${s.all} OR o."branchId" = ANY(${s.ids}::uuid[]))`;
}
