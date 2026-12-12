import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffPrincipal } from '../auth/auth.types.js';
import { CurrentStaff } from '../auth/guards.js';
import { AppError } from '../common/app-error.js';
import type { Page } from '../common/pagination.js';
import { normalizePhone } from '../common/phone.js';
import { Meta, type RequestMeta } from '../common/request-meta.js';
import { nextSequence } from '../common/sequence.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { type TenantClient, TenantDb } from '../database/tenant-db.service.js';
import { type ConsentKind, recordConsent } from '../consents/consents.js';
import { CurrentAccess, RequirePermission } from '../rbac/permission.guard.js';
import { type Access, can } from '../rbac/rbac.service.js';
import { TenantRoute } from '../tenancy/surface.js';

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => v || null);

const PatientFields = {
  fullNameAr: z.string().trim().min(2, 'اكتب اسم المريض').max(160),
  fullNameEn: text(160),
  sex: z.enum(['MALE', 'FEMALE']).nullable().optional().transform((v) => v ?? null),
  birthDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'التاريخ بالشكل YYYY-MM-DD')
    .nullable()
    .optional()
    .transform((v, ctx) => {
      if (!v) return null;
      const d = new Date(`${v}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d > new Date() || d.getUTCFullYear() < 1900) ctx.addIssue({ code: 'custom', message: 'تاريخ الميلاد مش منطقي' });
      return d;
    }),
  nationalId: text(30),
  phone: z
    .string()
    .trim()
    .nullable()
    .optional()
    .transform((v, ctx) => {
      if (!v) return null;
      const p = normalizePhone(v);
      if (!p) ctx.addIssue({ code: 'custom', message: 'رقم الموبايل مش صحيح' });
      return p;
    }),
  email: z
    .union([z.literal(''), z.email('الإيميل مش صحيح').max(200)])
    .nullable()
    .optional()
    .transform((v) => v?.toLowerCase() || null),
  addressText: text(400),
  preferredBranchId: z.uuid().nullable().optional().transform((v) => v ?? null),
};
/** What the patient agreed to at registration. Only agreements: a refusal needs no box ticked. */
const InitialConsents = z
  .object({
    dataProcessing: z.boolean().default(false),
    resultMessages: z.boolean().default(false),
    marketing: z.boolean().default(false),
    /** the privacy policy version shown at the desk */
    policyVersion: z.string().trim().max(20).optional(),
  })
  .strict();
const CreateBody = z.object({ ...PatientFields, confirmDuplicate: z.boolean().default(false), consents: InitialConsents.optional() }).strict();
const PatchBody = z.object(PatientFields).partial().strict();
const SearchQuery = z.object({
  q: z.string().trim().max(100).default(''),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const MedicalBody = z
  .object({
    bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']).nullable(),
    pregnancyStatus: z.enum(['PREGNANT', 'NOT_PREGNANT', 'UNKNOWN']).nullable(),
    notes: z
      .string()
      .trim()
      .max(4000)
      .nullable()
      .transform((v) => v || null),
  })
  .partial()
  .strict();
const NoteBody = z.object({ body: z.string().trim().min(1, 'اكتب الملاحظة').max(4000) }).strict();

const select = {
  id: true, patientNo: true, fullNameAr: true, fullNameEn: true, sex: true, birthDate: true, nationalId: true, phone: true, email: true,
  addressText: true, preferredBranchId: true, isActive: true, createdAt: true, updatedAt: true,
} as const;
type Row = { birthDate: Date | null } & Record<string, unknown>;
const out = ({ birthDate, ...p }: Row) => ({ ...p, birthDate: birthDate ? birthDate.toISOString().slice(0, 10) : null });

/** Arabic letters that people type interchangeably, folded for search (أ/إ/آ→ا, ة→ه, ى→ي). */
const FOLD_FROM = 'أإآةى';
const FOLD_TO = 'اااهي';
const fold = (s: string) => s.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Patient records of the lab (shared by all its branches). Medical details and internal notes have their
 * own permissions and every view of the medical profile is audited. Audit entries carry ids and field
 * names only, never patient data.
 */
@ApiTags('patients')
@TenantRoute()
@Controller('v1/patients')
export class PatientsController {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  /** Search by name (Arabic spelling variants match), phone, patient number or national ID. */
  @Get()
  @RequirePermission('patients.read')
  async search(@CurrentStaff() p: StaffPrincipal, @Query(new ZodPipe(SearchQuery)) q: z.output<typeof SearchQuery>): Promise<Page<ReturnType<typeof out>>> {
    return this.db.read(p.tenantId, async (db) => {
      const offset = (q.page - 1) * q.pageSize;
      if (!q.q) {
        const where = { anonymizedAt: null };
        const [items, total] = await Promise.all([
          db.patient.findMany({ where, orderBy: { createdAt: 'desc' }, skip: offset, take: q.pageSize, select }),
          db.patient.count({ where }),
        ]);
        return { items: items.map(out), page: q.page, pageSize: q.pageSize, total };
      }
      const name = `%${likeEscape(fold(q.q))}%`;
      const digits = q.q.replace(/\D/g, '');
      const phoneLike = digits.length >= 4 ? `%${digits.replace(/^0/, '')}%` : null;
      const cond = await db.$queryRaw<{ id: string; total: bigint }[]>`
        SELECT id, count(*) OVER () AS total FROM "Patient"
        WHERE "tenantId" = ${p.tenantId}::uuid AND "anonymizedAt" IS NULL AND (
          translate("fullNameAr", ${FOLD_FROM}, ${FOLD_TO}) ILIKE ${name}
          OR "fullNameEn" ILIKE ${name}
          OR "patientNo" ILIKE ${`%${likeEscape(q.q)}%`}
          OR "nationalId" = ${q.q}
          OR (${phoneLike}::text IS NOT NULL AND "phone" LIKE ${phoneLike})
        )
        ORDER BY "createdAt" DESC OFFSET ${offset} LIMIT ${q.pageSize}`;
      const ids = cond.map((r) => r.id);
      const rows = ids.length ? await db.patient.findMany({ where: { id: { in: ids } }, select }) : [];
      const byId = new Map(rows.map((r) => [r.id, r]));
      return { items: ids.map((id) => out(byId.get(id)!)), page: q.page, pageSize: q.pageSize, total: Number(cond[0]?.total ?? 0) };
    });
  }

  @Get(':id')
  @RequirePermission('patients.read')
  async get(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    const row = await this.db.read(p.tenantId, (db) => db.patient.findFirst({ where: { id, anonymizedAt: null }, select }));
    if (!row) throw AppError.notFound();
    return out(row);
  }

  /**
   * Registers a patient with the next patient number. A record with the same national ID, or the same phone
   * and a similar name, answers 409 POSSIBLE_DUPLICATE with the candidates; send `confirmDuplicate` to go on.
   */
  @Post()
  @RequirePermission('patients.create')
  async create(@CurrentStaff() p: StaffPrincipal, @CurrentAccess() a: Access, @Body(new ZodPipe(CreateBody)) b: z.output<typeof CreateBody>, @Meta() meta: RequestMeta) {
    const { confirmDuplicate, consents, ...data } = b;
    const agreed: ConsentKind[] = consents
      ? [...(consents.dataProcessing ? (['DATA_PROCESSING'] as const) : []), ...(consents.resultMessages ? (['RESULT_MESSAGES'] as const) : []), ...(consents.marketing ? (['MARKETING_MESSAGES'] as const) : [])]
      : [];
    if (agreed.length && !can(a, 'patients.consents')) throw AppError.forbidden('PERMISSION_DENIED', 'مش مسموحلك تسجل موافقات المرضى. سجّل المريض من غير الموافقات، أو كلّم مدير المعمل.');
    const row = await this.db.tx(p.tenantId, async (db) => {
      if (data.preferredBranchId) await assertBranch(db, data.preferredBranchId);
      if (!confirmDuplicate) {
        const dupes = await this.duplicates(db, data);
        if (dupes.length) throw AppError.conflict('POSSIBLE_DUPLICATE', 'فيه مريض مسجل ببيانات قريبة. اتأكد إنه مش نفس الشخص.', { candidates: dupes.map(out) });
      }
      const n = await nextSequence(db, p.tenantId, 'PATIENT');
      const created = await db.patient.create({ data: { tenantId: p.tenantId, ...data, patientNo: `P-${n.toString().padStart(6, '0')}`, createdById: p.userId }, select });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'patient.create', entityType: 'Patient', entityId: created.id, metadata: { duplicateConfirmed: confirmDuplicate }, meta }, db);
      for (const type of agreed) {
        await recordConsent(db, this.audit, p.tenantId, created.id, { type, granted: true, policyVersion: consents?.policyVersion }, { type: 'STAFF', id: p.userId }, meta);
      }
      return created;
    });
    return out(row);
  }

  @Patch(':id')
  @RequirePermission('patients.update')
  async update(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PatchBody)) b: z.output<typeof PatchBody>, @Meta() meta: RequestMeta) {
    const row = await this.db.tx(p.tenantId, async (db) => {
      if (!(await db.patient.count({ where: { id, anonymizedAt: null } }))) throw AppError.notFound();
      if (b.preferredBranchId) await assertBranch(db, b.preferredBranchId);
      const updated = await db.patient.update({ where: { id }, data: b, select });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'patient.update', entityType: 'Patient', entityId: id, metadata: { fields: Object.keys(b) }, meta }, db);
      return updated;
    });
    return out(row);
  }

  /** Medical profile. Every view is recorded in the audit log. */
  @Get(':id/medical')
  @RequirePermission('patients.medical')
  async medical(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      if (!(await db.patient.count({ where: { id, anonymizedAt: null } }))) throw AppError.notFound();
      const m = await db.patientMedicalProfile.findFirst({ where: { patientId: id }, select: { bloodGroup: true, pregnancyStatus: true, notes: true, updatedAt: true } });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'patient.medical_view', entityType: 'Patient', entityId: id, meta }, db);
      return m ?? { bloodGroup: null, pregnancyStatus: null, notes: null, updatedAt: null };
    });
  }

  @Put(':id/medical')
  @RequirePermission('patients.medical')
  async setMedical(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(MedicalBody)) b: z.output<typeof MedicalBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      const patient = await db.patient.findFirst({ where: { id, anonymizedAt: null }, select: { sex: true } });
      if (!patient) throw AppError.notFound();
      if (b.pregnancyStatus === 'PREGNANT' && patient.sex === 'MALE') throw AppError.badRequest('PREGNANCY_SEX', 'حالة الحمل مش مناسبة لمريض ذكر.');
      const m = await db.patientMedicalProfile.upsert({
        where: { tenantId_patientId: { tenantId: p.tenantId, patientId: id } },
        create: { tenantId: p.tenantId, patientId: id, ...b, updatedById: p.userId },
        update: { ...b, updatedById: p.userId },
        select: { bloodGroup: true, pregnancyStatus: true, notes: true, updatedAt: true },
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'patient.medical_update', entityType: 'Patient', entityId: id, metadata: { fields: Object.keys(b) }, meta }, db);
      return m;
    });
  }

  @Get(':id/notes')
  @RequirePermission('patients.notes.read')
  async notes(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.read(p.tenantId, async (db) => {
      if (!(await db.patient.count({ where: { id, anonymizedAt: null } }))) throw AppError.notFound();
      return db.patientNote.findMany({
        where: { patientId: id },
        orderBy: { createdAt: 'desc' },
        take: 200,
        select: { id: true, body: true, createdAt: true, author: { select: { id: true, fullNameAr: true } } },
      });
    });
  }

  @Post(':id/notes')
  @RequirePermission('patients.notes.write')
  async addNote(@CurrentStaff() p: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(NoteBody)) b: z.output<typeof NoteBody>, @Meta() meta: RequestMeta) {
    return this.db.tx(p.tenantId, async (db) => {
      if (!(await db.patient.count({ where: { id, anonymizedAt: null } }))) throw AppError.notFound();
      const note = await db.patientNote.create({
        data: { tenantId: p.tenantId, patientId: id, authorId: p.userId, body: b.body },
        select: { id: true, body: true, createdAt: true, author: { select: { id: true, fullNameAr: true } } },
      });
      await this.audit.record(p.tenantId, { actorType: 'STAFF', actorId: p.userId, action: 'patient.note', entityType: 'Patient', entityId: id, meta }, db);
      return note;
    });
  }

  /** Same national ID, or same phone with a name that shares its first word. */
  private async duplicates(db: TenantClient, d: { nationalId: string | null; phone: string | null; fullNameAr: string }) {
    const or = [...(d.nationalId ? [{ nationalId: d.nationalId }] : []), ...(d.phone ? [{ phone: d.phone }] : [])];
    if (!or.length) return [];
    const rows = await db.patient.findMany({ where: { anonymizedAt: null, OR: or }, select, take: 10 });
    const first = fold(d.fullNameAr.split(/\s+/)[0] ?? '');
    return rows.filter((r) => (d.nationalId && r.nationalId === d.nationalId) || fold(String(r.fullNameAr)).split(/\s+/)[0] === first);
  }
}

async function assertBranch(db: TenantClient, id: string): Promise<void> {
  if (!(await db.branch.count({ where: { id } }))) throw AppError.badRequest('BRANCH_INVALID', 'الفرع مش موجود.');
}
