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
