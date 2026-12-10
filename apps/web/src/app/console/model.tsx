/** Shapes returned by the platform API (apps/api/src/platform/*) and their Arabic labels. */

export type TenantStatus = "PENDING_APPROVAL" | "REJECTED" | "TRIAL" | "ACTIVE" | "PAST_DUE" | "SUSPENDED" | "CANCELLED" | "PENDING_DELETION";
export type SubscriptionStatus = "TRIALING" | "ACTIVE" | "PAST_DUE" | "GRACE" | "SUSPENDED" | "CANCELLED" | "EXPIRED";
export type PlatformRole = "SUPER_ADMIN" | "SUPPORT" | "BILLING" | "READ_ONLY";
export type Interval = "MONTHLY" | "ANNUAL";

export interface Me {
  id: string;
  email: string;
  fullName: string;
  role: PlatformRole;
}

export interface Overview {
  tenants: Partial<Record<TenantStatus, number>>;
  openInvoices: number;
  outstanding: { currency: string; amount: string }[];
}

export interface TenantRow {
  id: string;
  slug: string;
  nameAr: string;
  nameEn: string;
  status: TenantStatus;
  createdAt: string;
  contactEmail: string;
  primaryHost: string | null;
  branches: number;
  subscription: { status: SubscriptionStatus; currentPeriodEnd: string; trialEndsAt: string | null; plan: { code: string; nameEn: string } } | null;
}

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface Feature {
  key: string;
  type: "LIMIT" | "BOOLEAN";
  category: "limits" | "modules" | "features";
  nameAr: string;
  nameEn: string;
  unit: string | null;
}

export type Effective = Record<string, { enabled: boolean; limit: string | null }>;

export interface TenantDetail {
  id: string;
  slug: string;
  nameAr: string;
  nameEn: string;
  legalName: string;
  status: TenantStatus;
  suspensionReason: string | null;
  contactEmail: string;
  contactPhone: string;
  commercialRegNo: string | null;
  taxNumber: string | null;
  currency: string;
  createdAt: string;
  tenantDomains: { id: string; hostname: string; status: string; isPrimary: boolean }[];
  tenantSettings: { key: string; value: unknown }[];
  users: { id: string; fullNameAr: string; email: string | null; phone: string | null; isActive: boolean }[];
  subscription: {
    id: string;
    status: SubscriptionStatus;
    interval: Interval;
    currentPeriodStart: string;
    currentPeriodEnd: string;
    trialEndsAt: string | null;
    graceEndsAt: string | null;
    plan: { id: string; code: string; nameAr: string; nameEn: string };
  } | null;
  usage: Partial<Record<string, number>>;
  entitlements: { features: Effective };
  overrides: { featureKey: string; enabled: boolean; limitValue: string | null; reason: string; expiresAt: string | null }[];
}

export interface Invoice {
  id: string;
  number: string;
  status: "DRAFT" | "OPEN" | "PAID" | "VOID" | "UNCOLLECTIBLE";
  currency: string;
  subtotal: string;
  taxTotal: string;
  total: string;
  amountPaid: string;
  periodStart: string | null;
  periodEnd: string | null;
  issuedAt: string | null;
  dueAt: string | null;
  paidAt: string | null;
  payments: { id: string; amount: string; providerRef: string | null; paidAt: string | null }[];
}

export interface Plan {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  descriptionAr: string | null;
  descriptionEn: string | null;
  trialDays: number;
  isPublic: boolean;
  isActive: boolean;
  sortOrder: number;
  prices: { id: string; interval: Interval; currency: string; amount: string; isActive: boolean }[];
  entitlements: { featureKey: string; enabled: boolean; limitValue: string | null }[];
}

export interface BillingSettings {
  pastDueDays: number;
  graceDays: number;
  invoiceLeadDays: number;
  invoiceDueDays: number;
  taxRatePercent: string;
}

type Tone = "ok" | "info" | "warn" | "crit" | "muted";
export const toneCls: Record<Tone, string> = {
  ok: "bg-ok-wash text-ok",
  info: "bg-cobalt-wash text-cobalt-ink",
  warn: "bg-warn-wash text-warn",
  crit: "bg-crit-wash text-crit",
  muted: "bg-line-2 text-ink-2",
};

export const tenantStatus: Record<TenantStatus, { label: string; tone: Tone }> = {
  PENDING_APPROVAL: { label: "مستني الموافقة", tone: "warn" },
  REJECTED: { label: "مرفوض", tone: "muted" },
  TRIAL: { label: "تجربة", tone: "info" },
  ACTIVE: { label: "نشط", tone: "ok" },
  PAST_DUE: { label: "متأخر في الدفع", tone: "warn" },
  SUSPENDED: { label: "موقوف", tone: "crit" },
  CANCELLED: { label: "ملغي", tone: "muted" },
  PENDING_DELETION: { label: "في انتظار الحذف", tone: "muted" },
};

export const subscriptionStatus: Record<SubscriptionStatus, { label: string; tone: Tone }> = {
  TRIALING: { label: "فترة تجربة", tone: "info" },
  ACTIVE: { label: "مدفوع", tone: "ok" },
  PAST_DUE: { label: "متأخر", tone: "warn" },
  GRACE: { label: "فترة سماح", tone: "warn" },
  SUSPENDED: { label: "موقوف", tone: "crit" },
  CANCELLED: { label: "ملغي", tone: "muted" },
  EXPIRED: { label: "انتهت التجربة", tone: "crit" },
};

export const invoiceStatus: Record<Invoice["status"], { label: string; tone: Tone }> = {
  DRAFT: { label: "مسودة", tone: "muted" },
  OPEN: { label: "مستحقة", tone: "warn" },
  PAID: { label: "مدفوعة", tone: "ok" },
  VOID: { label: "ملغية", tone: "muted" },
  UNCOLLECTIBLE: { label: "متعذر تحصيلها", tone: "crit" },
};

export const roleLabel: Record<PlatformRole, string> = {
  SUPER_ADMIN: "مدير المنصة",
  SUPPORT: "دعم فني",
  BILLING: "حسابات",
  READ_ONLY: "اطلاع فقط",
};

export const intervalLabel: Record<Interval, string> = { MONTHLY: "شهري", ANNUAL: "سنوي" };

export const suspensionLabel = (reason: string | null): string | null => {
  if (!reason) return null;
  if (reason === "auto:trial_expired") return "اتوقف تلقائي: التجربة خلصت من غير دفع";
  if (reason === "auto:non_payment") return "اتوقف تلقائي: الفاتورة متدفعتش بعد فترة السماح";
  return reason.startsWith("manual:") ? `اتوقف يدوي: ${reason.slice(7)}` : reason;
};

const dateFmt = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { day: "numeric", month: "short", year: "numeric" });
export const fmtDate = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso)) : "—");

export const currencyLabel = (c: string) => (c === "EGP" ? "ج.م" : c);

export function Badge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={`inline-flex whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium ${toneCls[tone]}`}>{children}</span>;
}

/** Money stays exact: amounts travel as "1234.50" strings and are compared/subtracted as integer piastres. */
export const toCents = (s: string): bigint => {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s.trim());
  if (!m) throw new Error(`not an amount: ${s}`);
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
};
export const fromCents = (c: bigint): string => `${c / 100n}.${(c % 100n).toString().padStart(2, "0")}`;
