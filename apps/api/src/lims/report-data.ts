import type { TenantClient } from '../database/tenant-db.service.js';
import { person, resultOut, resultSelect, sortResults } from './result-shape.js';

/**
 * The current report of an order as printed: released results only, the latest version that is not revoked.
 * Null when nothing was released yet. The caller checks who may see it and records the view.
 */
export async function loadReport(db: TenantClient, orderId: string) {
  const o = await db.order.findUnique({
    where: { id: orderId },
    select: {
      id: true, orderNo: true, createdAt: true, branchId: true, status: true,
      referringDoctor: { select: { fullNameAr: true, fullNameEn: true } },
      branch: { select: { nameAr: true, nameEn: true, addressAr: true, phone: true } },
      patient: { select: { patientNo: true, fullNameAr: true, fullNameEn: true, sex: true, birthDate: true } },
    },
  });
  if (!o) return null;
  const report = await db.report.findFirst({
    where: { orderId, status: { not: 'REVOKED' } },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, status: true, verificationCode: true, releasedAt: true, amendmentReason: true, releasedBy: person },
  });
  if (!report) return null;
  const lab = await db.tenant.findFirstOrThrow({ select: { nameAr: true, nameEn: true } });
  const results = await db.result.findMany({ where: { orderId, status: { in: ['RELEASED', 'AMENDED'] } }, select: resultSelect });
  const collected = results.map((r) => r.specimen?.collectedAt).filter((d): d is Date => !!d).sort((x, y) => x.getTime() - y.getTime())[0] ?? null;
  const approvers = await db.resultApproval.findMany({
    where: { resultId: { in: results.map((r) => r.id) }, stage: 'AUTHORIZED_APPROVAL', decision: 'APPROVED' },
    distinct: ['actorId'],
    select: { actor: person },
  });
  return {
    branchId: o.branchId,
    lab,
    branch: o.branch,
    order: { id: o.id, orderNo: o.orderNo, createdAt: o.createdAt, collectedAt: collected, complete: o.status === 'RELEASED', referredBy: o.referringDoctor },
    patient: { ...o.patient, birthDate: o.patient.birthDate?.toISOString().slice(0, 10) ?? null },
    report,
    approvedBy: approvers.map((x) => x.actor.fullNameAr),
    results: sortResults(results).map((r) => resultOut(r)),
  };
}

export type LoadedReport = NonNullable<Awaited<ReturnType<typeof loadReport>>>;

/**
 * What a patient sees: the printed report and nothing about the lab's internal workflow
 * (no staff ids, specimen tracking, approval trail or who entered what).
 */
export function patientCopy(r: LoadedReport) {
  return {
    lab: r.lab,
    branch: r.branch,
    order: r.order,
    patient: r.patient,
    report: { version: r.report.version, status: r.report.status, verificationCode: r.report.verificationCode, releasedAt: r.report.releasedAt, amendmentReason: r.report.amendmentReason },
    approvedBy: r.approvedBy,
    results: r.results.map((x) => ({
      id: x.id,
      status: x.status,
      value: x.value,
      unit: x.unit,
      flag: x.flag,
      refText: x.refText,
      comment: x.comment,
      test: { code: x.test.code, nameAr: x.test.nameAr, nameEn: x.test.nameEn, category: x.test.category ? { nameAr: x.test.category.nameAr, nameEn: x.test.category.nameEn } : null },
    })),
  };
}
