import type { AuditService } from '../audit/audit.service.js';
import { addDays, labInstant, labWall } from '../booking/clock.js';
import { AppError } from '../common/app-error.js';
import type { RequestMeta } from '../common/request-meta.js';
import type { TenantClient } from '../database/tenant-db.service.js';
import type { Prisma } from '../generated/prisma/client.js';

/** The consents the lab records, in the order the screens show them. Research use is not offered: nothing uses it yet. */
export const CONSENT_TYPES = ['DATA_PROCESSING', 'RESULT_MESSAGES', 'MARKETING_MESSAGES', 'DOCTOR_ACCESS'] as const;
export type ConsentKind = (typeof CONSENT_TYPES)[number];
/** Held once per patient. Doctor access is held per doctor. */
export const GENERAL_TYPES = ['DATA_PROCESSING', 'RESULT_MESSAGES', 'MARKETING_MESSAGES'] as const;

/**
 * What the patient agrees to, as every screen shows it. A recorded consent keeps the version it was given under: the
 * privacy policy's version for DATA_PROCESSING, WORDING_VERSION for the rest. Change a statement, raise WORDING_VERSION.
 */
export const WORDING_VERSION = '1';
export const CONSENT_TEXT: Record<ConsentKind, { title: string; statement: string }> = {
  DATA_PROCESSING: {
    title: 'سياسة الخصوصية',
    statement: 'قريت سياسة الخصوصية بتاعة المعمل، وموافق إن بياناتي تتسجل وتتعالج بالطريقة اللي فيها.',
  },
  RESULT_MESSAGES: {
    title: 'رسايل النتايج',
    statement: 'موافق إن المعمل يبعتلي رسالة لما نتايجي تجهز. الرسالة فيها رابط بس من غير أي نتايج، والرابط مبيفتحش غير بكود.',
  },
  MARKETING_MESSAGES: { title: 'رسايل العروض', statement: 'موافق إن المعمل يبعتلي عروض وأخبار.' },
  DOCTOR_ACCESS: { title: 'مشاركة النتايج مع دكتور', statement: 'موافق إن الدكتور ده يقدر يشوف نتايجي.' },
};

export const POLICY_TYPE = 'PRIVACY';
export const POLICY_LOCALE = 'ar';

export const policyMissing = (): AppError =>
  AppError.conflict('POLICY_MISSING', 'المعمل لسه منشرش سياسة الخصوصية، فمينفعش تتسجل موافقة عليها. انشرها الأول من صفحة سياسة الخصوصية.');

/** The lab's privacy policy in force: its newest published version. */
export function currentPolicy(db: TenantClient) {
  return db.legalDocument.findFirst({
    where: { type: POLICY_TYPE, locale: POLICY_LOCALE, publishedAt: { not: null } },
    orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
    select: { version: true, content: true, publishedAt: true },
  });
}

const consentSelect = {
  id: true, type: true, granted: true, doctorId: true, policyVersion: true, expiresAt: true, at: true, recordedByType: true, recordedById: true,
} satisfies Prisma.PatientConsentSelect;
type ConsentRow = Prisma.PatientConsentGetPayload<{ select: typeof consentSelect }>;
/** Newest first. `at` can repeat within a millisecond; ids are time-ordered too. */
const newest = [{ at: 'desc' as const }, { id: 'desc' as const }];

/** In force: granted, and not past its end date. */
export const isActive = (r: { granted: boolean; expiresAt: Date | null }, now = new Date()): boolean => r.granted && (!r.expiresAt || r.expiresAt > now);

export type ConsentState = 'GRANTED' | 'REFUSED' | 'EXPIRED' | 'NONE';
const stateOf = (r: ConsentRow | undefined, now: Date): ConsentState => (!r ? 'NONE' : !r.granted ? 'REFUSED' : isActive(r, now) ? 'GRANTED' : 'EXPIRED');

/** Whether the lab may tell this patient by message that results are ready. */
export async function messagesAllowed(db: TenantClient, patientId: string): Promise<boolean> {
  const r = await db.patientConsent.findFirst({ where: { patientId, type: 'RESULT_MESSAGES', doctorId: null }, orderBy: newest, select: { granted: true, expiresAt: true } });
  return !!r && isActive(r);
}

/** "Until the end of this day in the lab": the start of the next day, as an instant. */
export function endOfLabDay(date: string, timeZone: string): Date {
  return labInstant(addDays(date, 1), '00:00', timeZone);
}
/** The last day an end instant from `endOfLabDay` covers. */
const lastDayOf = (end: Date, timeZone: string): string => labWall(new Date(end.getTime() - 1), timeZone).date;

export interface ConsentDecision {
  type: ConsentKind;
  granted: boolean;
  doctorId?: string | null;
  expiresAt?: Date | null;
  /** The policy version the person read; a grant against an older one is refused, so no one agrees to text they did not see. */
  policyVersion?: string | null;
}
export interface ConsentActor {
  type: 'STAFF' | 'PATIENT';
  id: string;
  /** the portal account that made the decision */
  accountId?: string | null;
}

/**
 * Records a patient's decision, unless it changes nothing: a grant on the terms already in force, or a refusal of
 * something not in force. A first refusal is recorded, so "never asked" and "said no" stay apart. Doctor access also
 * opens or closes the doctor's access to this patient. Returns the new decision's id, or null when nothing changed.
 */
export async function recordConsent(
  db: TenantClient,
  audit: AuditService,
  tenantId: string,
  patientId: string,
  d: ConsentDecision,
  by: ConsentActor,
  meta: RequestMeta,
): Promise<string | null> {
  const now = new Date();
  const doctorId = d.type === 'DOCTOR_ACCESS' ? (d.doctorId ?? null) : null;
  if (d.type === 'DOCTOR_ACCESS') {
    if (!doctorId) throw AppError.badRequest('DOCTOR_REQUIRED', 'اختار الدكتور.');
    const doctor = await db.doctor.findFirst({ where: { id: doctorId }, select: { isActive: true } });
    if (!doctor) throw AppError.badRequest('DOCTOR_INVALID', 'الدكتور مش موجود.');
    if (d.granted && !doctor.isActive) throw AppError.conflict('DOCTOR_INACTIVE', 'الدكتور ده متوقف في المعمل، مينفعش تشاركه نتايج.');
  }
  const expiresAt = d.type === 'DOCTOR_ACCESS' && d.granted ? (d.expiresAt ?? null) : null;
  if (expiresAt && expiresAt <= now) throw AppError.badRequest('EXPIRY_PAST', 'تاريخ النهاية لازم يكون النهارده أو بعده.');

  let version = WORDING_VERSION;
  if (d.type === 'DATA_PROCESSING') {
    const policy = await currentPolicy(db);
    if (!policy) throw policyMissing();
    if (d.granted && d.policyVersion && d.policyVersion !== policy.version) {
      throw AppError.conflict('POLICY_CHANGED', 'سياسة الخصوصية اتحدّثت من شوية. اقرا النسخة الجديدة الأول وبعدين سجّل الموافقة.', { version: policy.version });
    }
    version = policy.version;
  }

  const last = await db.patientConsent.findFirst({ where: { patientId, type: d.type, doctorId }, orderBy: newest, select: consentSelect });
  if (d.granted && last && isActive(last, now) && last.policyVersion === version && (last.expiresAt?.getTime() ?? null) === (expiresAt?.getTime() ?? null)) return null;
  // nothing in force to take back (a doctor never given access needs no refusal on file)
  if (!d.granted && (last ? !isActive(last, now) : d.type === 'DOCTOR_ACCESS')) return null;

  const row = await db.patientConsent.create({
    data: {
      tenantId, patientId, accountId: by.accountId ?? null, type: d.type, granted: d.granted, doctorId, policyVersion: version, expiresAt,
      ip: meta.ip, userAgent: meta.userAgent, recordedByType: by.type, recordedById: by.id, at: now,
    },
    select: { id: true },
  });
  if (doctorId) {
    // one open access per doctor and patient: a new grant replaces the old one (and its end date)
    await db.doctorPatientAccess.updateMany({ where: { doctorId, patientId, revokedAt: null }, data: { revokedAt: now } });
    if (d.granted) await db.doctorPatientAccess.create({ data: { tenantId, doctorId, patientId, consentId: row.id, grantedAt: now, expiresAt } });
  }
  await audit.record(
    tenantId,
    {
      actorType: by.type, actorId: by.id, action: 'patient.consent', entityType: 'Patient', entityId: patientId,
      metadata: { consentId: row.id, type: d.type, granted: d.granted, doctorId, policyVersion: version, expiresAt: expiresAt?.toISOString() ?? null },
      meta,
    },
    db,
  );
  return row.id;
}

/**
 * A patient's consents as the screens show them: the three general ones (including never decided), doctor access per
 * doctor, and the decisions so far. Staff see who recorded each decision; a patient sees "the lab" or "you".
 */
export async function consentView(db: TenantClient, patientId: string, audience: 'staff' | 'patient') {
  const now = new Date();
  const policy = await currentPolicy(db);
  const { timezone: timeZone } = await db.tenant.findFirstOrThrow({ select: { timezone: true } });
  const rows = await db.patientConsent.findMany({ where: { patientId }, orderBy: newest, select: consentSelect, take: 500 });

  const latest = new Map<string, ConsentRow>();
  for (const r of rows) {
    const k = `${r.type}:${r.doctorId ?? ''}`;
    if (!latest.has(k)) latest.set(k, r);
  }
  // A "no" that follows a "yes" on the same consent is a withdrawal, not a refusal (rows are newest first).
  const withdrew = new Set<string>();
  const before = new Map<string, boolean>();
  for (const r of [...rows].reverse()) {
    const k = `${r.type}:${r.doctorId ?? ''}`;
    if (!r.granted && before.get(k)) withdrew.add(r.id);
    before.set(k, r.granted);
  }
  const doctorIds = [...new Set(rows.flatMap((r) => (r.doctorId ? [r.doctorId] : [])))];
  const doctors = doctorIds.length ? await db.doctor.findMany({ where: { id: { in: doctorIds } }, select: { id: true, doctorNo: true, fullNameAr: true, specialty: true, isActive: true } }) : [];
  const doctorOf = new Map(doctors.map((x) => [x.id, x]));
  const staffIds = audience === 'staff' ? [...new Set(rows.flatMap((r) => (r.recordedByType === 'STAFF' && r.recordedById ? [r.recordedById] : [])))] : [];
  const staff = staffIds.length ? await db.user.findMany({ where: { id: { in: staffIds } }, select: { id: true, fullNameAr: true } }) : [];
  const staffName = new Map(staff.map((x) => [x.id, x.fullNameAr]));

  const by = (r: ConsentRow) =>
    audience === 'staff'
      ? { kind: r.recordedByType === 'PATIENT' ? ('PORTAL' as const) : ('STAFF' as const), name: r.recordedByType === 'STAFF' ? (staffName.get(r.recordedById ?? '') ?? null) : null }
      : { kind: r.recordedByType === 'PATIENT' ? ('PORTAL' as const) : ('LAB' as const), name: null };
  const expiresOn = (r: ConsentRow) => (r.expiresAt ? lastDayOf(r.expiresAt, timeZone) : null);
  const currentVersion = (type: ConsentKind) => (type === 'DATA_PROCESSING' ? (policy?.version ?? null) : WORDING_VERSION);

  return {
    policy: policy ? { version: policy.version, publishedAt: policy.publishedAt } : null,
    consents: GENERAL_TYPES.map((type) => {
      const r = latest.get(`${type}:`);
      const state = stateOf(r, now);
      const version = currentVersion(type);
      return {
        type, ...CONSENT_TEXT[type], state, currentVersion: version,
        // agreed to an older policy or wording: worth asking again
        outdated: state === 'GRANTED' && version !== null && r!.policyVersion !== version,
        last: r ? { granted: r.granted, withdrawn: withdrew.has(r.id), at: r.at, version: r.policyVersion, by: by(r) } : null,
      };
    }),
    doctors: [...latest.values()]
      .filter((r) => r.type === 'DOCTOR_ACCESS' && r.doctorId)
      .map((r) => {
        const doc = doctorOf.get(r.doctorId!);
        return {
          doctor: { id: r.doctorId!, doctorNo: doc?.doctorNo ?? '', fullNameAr: doc?.fullNameAr ?? '', specialty: doc?.specialty ?? null, isActive: doc?.isActive ?? false },
          state: stateOf(r, now), at: r.at, expiresAt: r.expiresAt, expiresOn: expiresOn(r), by: by(r),
        };
      })
      .sort((a, b) => Number(b.state === 'GRANTED') - Number(a.state === 'GRANTED') || b.at.getTime() - a.at.getTime()),
    statements: { DOCTOR_ACCESS: CONSENT_TEXT.DOCTOR_ACCESS },
    history: rows.slice(0, audience === 'staff' ? 100 : 30).map((r) => ({
      id: r.id, type: r.type, title: CONSENT_TEXT[r.type as ConsentKind]?.title ?? r.type, granted: r.granted, withdrawn: withdrew.has(r.id), at: r.at, version: r.policyVersion,
      doctor: r.doctorId ? { id: r.doctorId, fullNameAr: doctorOf.get(r.doctorId)?.fullNameAr ?? '' } : null,
      expiresOn: expiresOn(r), by: by(r),
    })),
  };
}
