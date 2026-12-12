import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { nextSequence } from '../common/sequence.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb, type TenantClient } from '../database/tenant-db.service.js';
import { labClock } from '../finance/numbering.js';
import { type Range, within } from '../finance/reports.controller.js';
import { Prisma } from '../generated/prisma/client.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, branchesWith } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';
import { addDays, day, DoctorFields, localDate, monthsBack } from './fields.js';

const CreateBody = z.object({ ...DoctorFields, confirmDuplicate: z.boolean().default(false) }).strict();
const PatchBody = z
  .object({ ...DoctorFields, isActive: z.boolean() })
  .partial()
  .strict();
const ListQuery = z.object({
  q: z.string().trim().max(80).default(''),
  active: z.enum(['1', '0', 'all']).default('1'),
});
const StatsQuery = z
  .object({ from: day.optional(), to: day.optional(), branchId: z.uuid().optional() })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { message: 'بداية الفترة بعد نهايتها', path: ['from'] });

const select = {
  id: true, doctorNo: true, fullNameAr: true, fullNameEn: true, specialty: true, licenseNo: true, phone: true, email: true,
  clinicName: true, clinicAddress: true, isActive: true, createdAt: true,
} satisfies Prisma.DoctorSelect;

/**
 * The lab's directory of doctors who send patients, and how many patients, orders and tests each one referred.
 *
 * Referral figures are counts for operational analytics only: no revenue, no money and nothing that could be
 * turned into a payment for referrals (docs/01 §6.9). Paying a doctor is only possible through a documented
 * service contract (see DoctorContractsController).
 */
@ApiTags('doctors')
@TenantRoute()
@Controller('v1/doctors')
export class DoctorsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('doctors.read', 'doctors.manage')
  async list(@CurrentStaff() p: StaffPrincipal, @Query(new ZodPipe(ListQuery)) q: z.output<typeof ListQuery>) {
    const digits = q.q.replace(/\D/g, '');
    return this.db.read(p.tenantId, (db) =>
      db.doctor.findMany({
        where: {
          ...(q.active === 'all' ? {} : { isActive: q.active === '1' }),
          ...(q.q
            ? {
                OR: [
                  { fullNameAr: { contains: q.q, mode: 'insensitive' } },
                  { fullNameEn: { contains: q.q, mode: 'insensitive' } },
                  { doctorNo: { contains: q.q, mode: 'insensitive' } },
                  { specialty: { contains: q.q, mode: 'insensitive' } },
                  { clinicName: { contains: q.q, mode: 'insensitive' } },
                  { licenseNo: { equals: q.q, mode: 'insensitive' } },
                  ...(digits.length >= 4 ? [{ phone: { contains: digits.replace(/^0/, '') } }] : []),
                ],
              }
            : {}),
        },
        orderBy: [{ isActive: 'desc' }, { fullNameAr: 'asc' }],
        take: q.q ? 30 : 500,
        select,
      }),
    );
  }

  /**
   * Doctors ranked by referrals in a period: orders and distinct patients, never money. Only branches where the
   * caller may see referral statistics are counted. Declared before `:id` so the path is not read as an id.
   */
  @Get('referrals')
  @RequirePermission('doctors.stats')
  async referrals(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Query(new ZodPipe(StatsQuery)) q: z.output<typeof StatsQuery>) {
    const scope = statsScope(a, q.branchId);
    return this.db.read(p.tenantId, async (db) => {
      const r = await range(db, q);
      const rows = await db.$queryRaw<{ doctorId: string | null; orders: number; patients: number }[]>`
        SELECT o."referringDoctorId" AS "doctorId", count(*)::int AS orders, count(DISTINCT o."patientId")::int AS patients
        FROM "Order" o
        WHERE o."tenantId" = ${p.tenantId}::uuid AND ${counted(r, scope)}
        GROUP BY 1`;
      const referred = rows.filter((x) => x.doctorId);
      const doctors = await db.doctor.findMany({ where: { id: { in: referred.map((x) => x.doctorId!) } }, select: { id: true, doctorNo: true, fullNameAr: true, specialty: true, isActive: true } });
      const none = rows.find((x) => !x.doctorId);
      return {
        from: r.from,
        to: r.to,
        branchId: q.branchId ?? null,
        doctors: referred
          .map((x) => ({ ...doctors.find((d) => d.id === x.doctorId)!, orders: x.orders, patients: x.patients }))
          .sort((x, y) => y.orders - x.orders || y.patients - x.patients || x.fullNameAr.localeCompare(y.fullNameAr, 'ar')),
        withoutDoctor: { orders: none?.orders ?? 0 },
      };
    });
  }

  @Get(':id')
  @RequirePermission('doctors.read', 'doctors.manage')
  async get(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      const d = await db.doctor.findUnique({ where: { id }, select });
      if (!d) throw AppError.notFound();
      return d;
    });
  }

  /**
   * Adds a doctor with the next doctor number. Reception may add one while registering an order. The same licence
   * number twice is refused; the same phone or name answers 409 POSSIBLE_DUPLICATE unless `confirmDuplicate`.
   */
  @Post()
  @RequirePermission('doctors.manage', 'orders.create')
  async create(@CurrentStaff() p: StaffPrincipal, @Body(new ZodPipe(CreateBody)) b: z.output<typeof CreateBody>, @Meta() meta: RequestMeta) {
    const { confirmDuplicate, ...data } = b;
    return this.db.tx(p.tenantId, async (db) => {
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`doctor-directory:${p.tenantId}`}))`;
      await assertLicenseFree(db, data.licenseNo);
      if (!confirmDuplicate) {
        const dupes = await possibleDuplicates(db, data);
        if (dupes.length) throw AppError.conflict('POSSIBLE_DUPLICATE', 'فيه دكتور متسجل بنفس الاسم أو التليفون. اتأكد إنه مش نفس الشخص.', { candidates: dupes });
      }
      const n = await nextSequence(db, p.tenantId, 'DOCTOR');
      const d = await db.doctor.create({ data: { tenantId: p.tenantId, doctorNo: `D-${n.toString().padStart(6, '0')}`, ...data }, select });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'doctor.create', entityType: 'Doctor', entityId: d.id, metadata: { doctorNo: d.doctorNo, duplicateConfirmed: confirmDuplicate }, meta }, db);
      return d;
    });
  }

  @Patch(':id')
  @RequirePermission('doctors.manage')
  async update(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PatchBody)) b: z.output<typeof PatchBody>, @Meta() meta: RequestMeta) {
    const data = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) as Prisma.DoctorUpdateInput;
    if (!Object.keys(data).length) throw AppError.badRequest('NOTHING_TO_CHANGE', 'مفيش حاجة اتغيرت.');
    return this.db.tx(p.tenantId, async (db) => {
      if (!(await db.doctor.count({ where: { id } }))) throw AppError.notFound();
      if (b.licenseNo) await assertLicenseFree(db, b.licenseNo, id);
      const d = await db.doctor.update({ where: { id }, data, select });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'doctor.update', entityType: 'Doctor', entityId: id, metadata: { fields: Object.keys(data) }, meta }, db);
      return d;
    });
  }

  /** One doctor's referrals per month and per branch, as counts: orders, distinct patients and tests. */
  @Get(':id/referral-stats')
  @RequirePermission('doctors.stats')
  async stats(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(StatsQuery)) q: z.output<typeof StatsQuery>) {
    const scope = statsScope(a, q.branchId);
    return this.db.read(p.tenantId, async (db) => {
      const doctor = await db.doctor.findUnique({ where: { id }, select: { id: true, doctorNo: true, fullNameAr: true } });
      if (!doctor) throw AppError.notFound();
      const r = await range(db, q);
      const mine = Prisma.sql`o."tenantId" = ${p.tenantId}::uuid AND o."referringDoctorId" = ${id}::uuid AND ${counted(r, scope)}`;
      const tests = Prisma.sql`(SELECT count(*) FROM "OrderItem" oi WHERE oi."tenantId" = o."tenantId" AND oi."orderId" = o."id" AND oi."testId" IS NOT NULL AND oi."status"::text <> 'CANCELLED')`;
      const months = await db.$queryRaw<{ month: string; orders: number; patients: number; tests: number }[]>`
        SELECT to_char((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${r.tz}, 'YYYY-MM') AS month,
               count(*)::int AS orders, count(DISTINCT o."patientId")::int AS patients, COALESCE(sum(${tests}), 0)::int AS tests
        FROM "Order" o WHERE ${mine}
        GROUP BY 1 ORDER BY 1`;
      const [totals] = await db.$queryRaw<{ orders: number; patients: number; tests: number }[]>`
        SELECT count(*)::int AS orders, count(DISTINCT o."patientId")::int AS patients, COALESCE(sum(${tests}), 0)::int AS tests
        FROM "Order" o WHERE ${mine}`;
      const branches = await db.$queryRaw<{ branchId: string; nameAr: string; orders: number; patients: number }[]>`
        SELECT o."branchId" AS "branchId", b."nameAr" AS "nameAr", count(*)::int AS orders, count(DISTINCT o."patientId")::int AS patients
        FROM "Order" o JOIN "Branch" b ON b."tenantId" = o."tenantId" AND b."id" = o."branchId"
        WHERE ${mine}
        GROUP BY 1, 2 ORDER BY 3 DESC`;
      return { doctor, from: r.from, to: r.to, branchId: q.branchId ?? null, totals: totals ?? { orders: 0, patients: 0, tests: 0 }, months: fillMonths(r.from, r.to, months), branches };
    });
  }
}

/** Where the caller may see referral statistics: all branches, or the ones their role covers. */
function statsScope(a: Access, branchId?: string): { all: boolean; ids: string[] } {
  const s = branchesWith(a, 'doctors.stats');
  if (branchId) {
    if (s !== 'all' && !s.includes(branchId)) throw AppError.forbidden('OUT_OF_SCOPE', 'مش مسموحلك تشوف إحصائيات الفرع ده.');
    return { all: false, ids: [branchId] };
  }
  return s === 'all' ? { all: true, ids: [] } : { all: false, ids: s };
}

/** Defaults to the last twelve months up to today, in the lab's time zone; at most three years. */
async function range(db: TenantClient, q: { from?: string; to?: string }): Promise<Range> {
  const { timeZone } = await labClock(db);
  const today = localDate(new Date(), timeZone);
  const to = q.to ?? today;
  const from = q.from ?? monthsBack(to, 11);
  if (from < addDays(to, -1100)) throw AppError.badRequest('RANGE_TOO_LONG', 'الفترة طويلة. اختار 3 سنين بالكتير.');
  return { from, to, tz: timeZone };
}

/** Orders that count as referrals: not cancelled, inside the period and the caller's branches. */
function counted(r: Range, scope: { all: boolean; ids: string[] }): Prisma.Sql {
  return Prisma.sql`o."status"::text NOT IN ('CANCELLED', 'DRAFT') AND ${within(Prisma.sql`o."createdAt"`, r)}
    AND (${scope.all} OR o."branchId" = ANY(${scope.ids}::uuid[]))`;
}

/** Every month of the period, with zeros where nothing was referred, so charts keep their gaps. */
function fillMonths<T extends { month: string }>(from: string, to: string, rows: T[]): (T | { month: string; orders: 0; patients: 0; tests: 0 })[] {
  const out: (T | { month: string; orders: 0; patients: 0; tests: 0 })[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const end = to.slice(0, 7);
  for (let i = 0; i < 40; i++) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    if (key > end) break;
    out.push(rows.find((x) => x.month === key) ?? { month: key, orders: 0, patients: 0, tests: 0 });
    m = m === 12 ? 1 : m + 1;
    if (m === 1) y++;
  }
  return out;
}

async function assertLicenseFree(db: TenantClient, licenseNo: string | null | undefined, exceptId?: string) {
  if (!licenseNo) return;
  const same = await db.doctor.findFirst({ where: { licenseNo: { equals: licenseNo, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true, doctorNo: true, fullNameAr: true } });
  if (same) throw AppError.conflict('LICENSE_EXISTS', `رقم الترخيص ده متسجل لدكتور تاني (${same.doctorNo}).`, { doctor: same });
}

async function possibleDuplicates(db: TenantClient, d: { fullNameAr: string; phone: string | null }) {
  const name = d.fullNameAr.replace(/\s+/g, ' ');
  return db.doctor.findMany({
    where: { OR: [{ fullNameAr: { equals: name, mode: 'insensitive' } }, ...(d.phone ? [{ phone: d.phone }] : [])] },
    take: 5,
    select: { id: true, doctorNo: true, fullNameAr: true, specialty: true, phone: true, isActive: true },
  });
}
