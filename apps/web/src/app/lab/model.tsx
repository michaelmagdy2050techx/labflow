/** Shapes returned by the lab API (apps/api/src/lab/*, subscription) and their Arabic labels. */

import type { ReactNode } from "react";

export type TenantStatus = "PENDING_APPROVAL" | "REJECTED" | "TRIAL" | "ACTIVE" | "PAST_DUE" | "SUSPENDED" | "CANCELLED" | "PENDING_DELETION";
export type SubscriptionStatus = "TRIALING" | "ACTIVE" | "PAST_DUE" | "GRACE" | "SUSPENDED" | "CANCELLED" | "EXPIRED";

export interface Access {
  owner: boolean;
  global: string[];
  byBranch: Record<string, string[]>;
  requiresMfa: boolean;
}

export interface BranchRef {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
}

export interface LabContext {
  user: { id: string; fullNameAr: string; fullNameEn: string | null; email: string | null; phone: string | null; isOwner: boolean; mfaEnabled: boolean; mfaVerified: boolean };
  lab: { id: string; slug: string; nameAr: string; nameEn: string; status: TenantStatus; suspensionReason: string | null; currency: string; timezone: string };
  subscription: {
    status: SubscriptionStatus;
    trialEndsAt: string | null;
    currentPeriodEnd: string;
    graceEndsAt: string | null;
    plan: { code: string; nameAr: string; nameEn: string };
  } | null;
  access: Access;
  branches: BranchRef[];
  setup: { activeBranches: number; activeStaff: number; staffWithoutPassword: number };
}

export interface Branch extends BranchRef {
  addressAr: string;
  addressEn: string | null;
  phone: string | null;
  email: string | null;
  staff: number;
  createdAt: string;
}

export interface StaffRole {
  roleId: string;
  key: string;
  nameAr: string;
  nameEn: string;
  branchId: string | null;
}

export interface Staff {
  id: string;
  fullNameAr: string;
  fullNameEn: string | null;
  email: string | null;
  phone: string | null;
  isOwner: boolean;
  isActive: boolean;
  mfaEnabled: boolean;
  hasPassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  branchIds: string[];
  roles: StaffRole[];
}

export interface SetupLink {
  link: string | null;
  emailed: boolean;
  expiresAt: string;
}

export interface Role {
  id: string;
  key: string;
  nameAr: string;
  nameEn: string;
  isSystem: boolean;
  branchScoped: boolean;
  permissions: string[];
  assigned: number;
}

export interface Permission {
  key: string;
  module: string;
  descriptionAr: string;
  descriptionEn: string;
  sensitive: boolean;
}

/** Mirrors `can()` in apps/api/src/rbac/rbac.service.ts. The API still enforces every check. */
export function can(a: Access, permission: string, branchId?: string): boolean {
  if (a.owner || a.global.includes(permission)) return true;
  if (branchId) return a.byBranch[branchId]?.includes(permission) ?? false;
  return Object.values(a.byBranch).some((p) => p.includes(permission));
}

/** True when the permission applies in every branch (lab-wide), not only in some. */
export const canEverywhere = (a: Access, permission: string) => a.owner || a.global.includes(permission);

export const moduleLabel: Record<string, string> = {
  dashboard: "اللوحة",
  patients: "المرضى",
  doctors: "الأطباء",
  catalog: "التحاليل والأسعار",
  appointments: "المواعيد",
  homevisits: "الزيارات المنزلية",
  orders: "الطلبات",
  specimens: "العينات",
  results: "النتايج",
  reports: "التقارير الطبية",
  lab: "تشغيل المعمل",
  finance: "الحسابات",
  inventory: "المخزون",
  analytics: "الإحصائيات",
  branches: "الفروع",
  employees: "الموظفين",
  roles: "الأدوار",
  notifications: "الإشعارات",
  integrations: "الربط مع أنظمة تانية",
  settings: "الإعدادات",
  billing: "الاشتراك",
  privacy: "الخصوصية",
  audit: "سجل العمليات",
};

export const tenantStatusLabel: Record<TenantStatus, string> = {
  PENDING_APPROVAL: "مستني الموافقة",
  REJECTED: "مرفوض",
  TRIAL: "فترة تجربة",
  ACTIVE: "شغال",
  PAST_DUE: "عليه فاتورة متأخرة",
  SUSPENDED: "موقوف",
  CANCELLED: "ملغي",
  PENDING_DELETION: "في انتظار الحذف",
};

export const subscriptionStatusLabel: Record<SubscriptionStatus, string> = {
  TRIALING: "تجربة",
  ACTIVE: "شغال",
  PAST_DUE: "متأخر في الدفع",
  GRACE: "مهلة سداد",
  SUSPENDED: "موقوف",
  CANCELLED: "ملغي",
  EXPIRED: "انتهى",
};

export const fmtDate = (iso: string | null | undefined, withTime = false) =>
  iso
    ? new Date(iso).toLocaleString("ar-EG-u-nu-latn", { day: "numeric", month: "short", year: "numeric", ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}) })
    : "—";

export const daysLeft = (iso: string | null | undefined) => (iso ? Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000) : null);

export function Tag({ tone = "quiet", children }: { tone?: "quiet" | "ok" | "warn" | "crit" | "info"; children: ReactNode }) {
  const cls = {
    quiet: "bg-bench text-ink-2",
    ok: "bg-ok-wash text-ok",
    warn: "bg-warn-wash text-warn",
    crit: "bg-crit-wash text-crit",
    info: "bg-cobalt-wash text-cobalt-ink",
  }[tone];
  return <span className={`inline-flex items-center whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${cls}`}>{children}</span>;
}

// ---- patients ----

export type Sex = "MALE" | "FEMALE";
export const sexLabel: Record<Sex, string> = { MALE: "ذكر", FEMALE: "أنثى" };

export interface Patient {
  id: string;
  patientNo: string;
  fullNameAr: string;
  fullNameEn: string | null;
  sex: Sex | null;
  birthDate: string | null;
  nationalId: string | null;
  phone: string | null;
  email: string | null;
  addressText: string | null;
  preferredBranchId: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface Paged<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

/** "34 سنة", "7 شهور" or "12 يوم" from a YYYY-MM-DD birth date. */
export function ageText(birthDate: string | null): string {
  if (!birthDate) return "—";
  const b = new Date(`${birthDate}T00:00:00`);
  const now = new Date();
  let years = now.getFullYear() - b.getFullYear();
  if (now.getMonth() < b.getMonth() || (now.getMonth() === b.getMonth() && now.getDate() < b.getDate())) years--;
  if (years >= 2) return `${years} سنة`;
  const months = (now.getFullYear() - b.getFullYear()) * 12 + now.getMonth() - b.getMonth() - (now.getDate() < b.getDate() ? 1 : 0);
  if (months >= 1) return `${months} ${months <= 10 ? "شهور" : "شهر"}`;
  return `${Math.max(0, Math.floor((now.getTime() - b.getTime()) / 86_400_000))} يوم`;
}

// ---- catalog ----

export type ResultType = "NUMERIC" | "TEXT" | "OPTION" | "CALCULATED";
export const resultTypeLabel: Record<ResultType, string> = { NUMERIC: "رقم", TEXT: "نص", OPTION: "اختيار من قايمة", CALCULATED: "محسوب من تحاليل تانية" };
export type CapColor = "lavender" | "red" | "gold" | "sky" | "grey" | "green";
export const capColorLabel: Record<CapColor, string> = { lavender: "بنفسجي", red: "أحمر", gold: "أصفر/ذهبي", sky: "أزرق فاتح", grey: "رمادي", green: "أخضر" };

export interface Lookup {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
  tests: number;
}
export interface Category extends Lookup {
  parentId: string | null;
  sortOrder: number;
}
export interface Container extends Lookup {
  capColor: CapColor | null;
  volumeMl: string | null;
}

export interface TestRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  categoryId: string | null;
  specimenTypeId: string | null;
  containerTypeId: string | null;
  resultType: ResultType;
  defaultUnit: string | null;
  turnaroundHours: number;
  fastingHours: number;
  price: string;
  isActive: boolean;
  isOrderableOnline: boolean;
  isOutsourced: boolean;
  approvedRanges: number;
}

export type RangeStatus = "DRAFT" | "APPROVED" | "RETIRED";
export interface Range {
  id: string;
  unit: string;
  sex: Sex | null;
  ageMinDays: number | null;
  ageMaxDays: number | null;
  low: string | null;
  high: string | null;
  criticalLow: string | null;
  criticalHigh: string | null;
  textNormal: string | null;
  displayText: string | null;
  status: RangeStatus;
  createdAt: string;
  reviewedAt: string | null;
  createdBy: { id: string; fullNameAr: string };
  reviewedBy: { id: string; fullNameAr: string } | null;
}

export interface TestDetail extends Omit<TestRow, "approvedRanges"> {
  slug: string;
  descriptionAr: string | null;
  descriptionEn: string | null;
  preparationAr: string | null;
  preparationEn: string | null;
  methodology: string | null;
  decimals: number;
  internalCost: string | null;
  outsourceLabName: string | null;
  loincCode: string | null;
  calculationFormula: string | null;
  options: { id: string; valueAr: string; valueEn: string; isAbnormal: boolean }[];
  branches: { branchId: string; isAvailable: boolean; priceOverride: string | null }[];
  ranges: Range[];
  priceHistory: { id: string; branchId: string | null; oldPrice: string | null; newPrice: string; reason: string | null; changedAt: string; changedBy: string | null }[];
}

export interface Package {
  id: string;
  type: "PACKAGE" | "PANEL" | "PROFILE";
  code: string;
  nameAr: string;
  nameEn: string;
  descriptionAr: string | null;
  price: string;
  isActive: boolean;
  isOrderableOnline: boolean;
  sortOrder: number;
  tests: { id: string; code: string; nameAr: string; nameEn: string; price: string; isActive: boolean }[];
  itemsTotal: string;
}
export const packageTypeLabel: Record<Package["type"], string> = { PACKAGE: "باقة", PANEL: "مجموعة تحاليل (Panel)", PROFILE: "بروفايل" };

/** Age band of a range in words, from days. */
export function ageBand(min: number | null, max: number | null): string {
  const fmt = (d: number) => (d % 365 === 0 ? `${d / 365} سنة` : d % 30 === 0 ? `${d / 30} شهر` : `${d} يوم`);
  if (min === null && max === null) return "كل الأعمار";
  if (min === null) return `أقل من ${fmt(max!)}`;
  if (max === null) return `${fmt(min)} فأكثر`;
  return `من ${fmt(min)} لأقل من ${fmt(max)}`;
}

/** Egyptian pound amounts as typed; the API returns exact strings, shown as they are. */
export const egp = (v: string) => `${v} ج.م`;
