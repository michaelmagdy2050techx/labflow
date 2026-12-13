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
  /** Optional plan modules the lab has, e.g. "module.inventory". */
  modules: string[];
  /** The user is a home-collection collector with their own task list. */
  collector: boolean;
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

/** A calendar day ("2026-12-12") shown as is, whatever the viewer's time zone. */
export const fmtDay = (day: string | null | undefined) =>
  day ? new Date(`${day.slice(0, 10)}T12:00:00Z`).toLocaleDateString("ar-EG-u-nu-latn", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—";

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

// ---- consents ----
export type ConsentType = "DATA_PROCESSING" | "RESULT_MESSAGES" | "MARKETING_MESSAGES" | "DOCTOR_ACCESS";
export type ConsentState = "GRANTED" | "REFUSED" | "EXPIRED" | "NONE";
/** STAFF (with the name, staff screens only), LAB (the patient's view of staff), PORTAL (decided in the patient portal) */
export interface ConsentBy {
  kind: "STAFF" | "LAB" | "PORTAL";
  name: string | null;
}
export interface ConsentItem {
  type: Exclude<ConsentType, "DOCTOR_ACCESS">;
  title: string;
  /** what the patient agrees to, in the patient's words */
  statement: string;
  state: ConsentState;
  currentVersion: string | null;
  /** agreed to an older policy or wording */
  outdated: boolean;
  /** withdrawn: a "no" after a "yes" on the same consent (vs. a first refusal) */
  last: { granted: boolean; withdrawn: boolean; at: string; version: string; by: ConsentBy } | null;
}
export interface DoctorConsent {
  doctor: { id: string; doctorNo: string; fullNameAr: string; specialty: string | null; isActive: boolean };
  state: ConsentState;
  at: string;
  expiresAt: string | null;
  /** last day covered, in the lab's calendar */
  expiresOn: string | null;
  by: ConsentBy;
}
export interface ConsentEntry {
  id: string;
  type: string;
  title: string;
  granted: boolean;
  withdrawn: boolean;
  at: string;
  version: string;
  doctor: { id: string; fullNameAr: string } | null;
  expiresOn: string | null;
  by: ConsentBy;
}
export interface ConsentView {
  policy: { version: string; publishedAt: string } | null;
  consents: ConsentItem[];
  doctors: DoctorConsent[];
  statements: { DOCTOR_ACCESS: { title: string; statement: string } };
  history: ConsentEntry[];
}
export interface PrivacyPolicy {
  version: string;
  content: string;
  publishedAt: string;
}
export const consentStateLabel: Record<ConsentState, string> = { GRANTED: "موافق", REFUSED: "مش موافق", EXPIRED: "انتهت", NONE: "لسه متسجلش" };
export const consentTone: Record<ConsentState, "ok" | "quiet" | "warn"> = { GRANTED: "ok", REFUSED: "quiet", EXPIRED: "quiet", NONE: "quiet" };

// ---- catalog ----

export type ResultType = "NUMERIC" | "TEXT" | "OPTION" | "CALCULATED";
export const resultTypeLabel: Record<ResultType, string> = { NUMERIC: "رقم", TEXT: "نص", OPTION: "اختيار من قايمة", CALCULATED: "محسوب من تحاليل تانية" };
export type CapColor = "lavender" | "red" | "gold" | "sky" | "grey" | "green";
/** The lab's label roll (width × height, mm) and thermal printer resolution. */
export interface LabelSettings {
  size: "50x25" | "38x25" | "57x32";
  dpi: 203 | 300;
  sizes?: string[];
}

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

// ---- orders and money ----

export type OrderStatus = "DRAFT" | "REGISTERED" | "AWAITING_COLLECTION" | "COLLECTED" | "IN_PROGRESS" | "PARTIALLY_RELEASED" | "RELEASED" | "CANCELLED";
export const orderStatusLabel: Record<OrderStatus, string> = {
  DRAFT: "مسودة",
  REGISTERED: "متسجل",
  AWAITING_COLLECTION: "مستني سحب العينة",
  COLLECTED: "العينة اتسحبت",
  IN_PROGRESS: "تحت الشغل",
  PARTIALLY_RELEASED: "نتايج طلعت جزئياً",
  RELEASED: "النتايج طلعت",
  CANCELLED: "ملغي",
};
export type InvoiceStatus = "DRAFT" | "ISSUED" | "PARTIALLY_PAID" | "PAID" | "VOID" | "REFUNDED";
export const invoiceStatusLabel: Record<InvoiceStatus, string> = {
  DRAFT: "مسودة",
  ISSUED: "مش مدفوعة",
  PARTIALLY_PAID: "مدفوعة جزئياً",
  PAID: "مدفوعة",
  VOID: "ملغية",
  REFUNDED: "اترجعت فلوسها",
};
export const invoiceTone: Record<InvoiceStatus, "quiet" | "ok" | "warn" | "crit" | "info"> = {
  DRAFT: "quiet",
  ISSUED: "warn",
  PARTIALLY_PAID: "warn",
  PAID: "ok",
  VOID: "quiet",
  REFUNDED: "quiet",
};
export type PayMethod = "CASH" | "CARD" | "MOBILE_WALLET" | "BANK_TRANSFER" | "INSTAPAY" | "ONLINE_GATEWAY";
export const payMethodLabel: Record<PayMethod, string> = {
  CASH: "كاش",
  CARD: "فيزا / كارت",
  MOBILE_WALLET: "محفظة موبايل",
  BANK_TRANSFER: "تحويل بنكي",
  INSTAPAY: "إنستاباي",
  ONLINE_GATEWAY: "دفع أونلاين",
};
export type Priority = "ROUTINE" | "URGENT" | "STAT";
export const priorityLabel: Record<Priority, string> = { ROUTINE: "عادي", URGENT: "مستعجل", STAT: "طارئ" };

export interface OrderRow {
  id: string;
  orderNo: string;
  status: OrderStatus;
  priority: Priority;
  createdAt: string;
  total: string;
  items: number;
  branch: { id: string; code: string; nameAr: string };
  patient: { id: string; patientNo: string; fullNameAr: string; phone: string | null };
  invoice: { id: string; status: InvoiceStatus; balanceDue: string } | null;
}

export interface Refund {
  id: string;
  amount: string;
  reason: string;
  status: "REQUESTED" | "APPROVED" | "REJECTED" | "PROCESSED";
  createdAt: string;
  processedAt: string | null;
  requestedById: string;
}
export interface Payment {
  id: string;
  paymentNo: string;
  method: PayMethod;
  amount: string;
  status: "PENDING" | "SUCCEEDED" | "FAILED" | "REFUNDED" | "PARTIALLY_REFUNDED" | "CANCELLED";
  paidAt: string | null;
  providerRef: string | null;
  receivedBy: { id: string; fullNameAr: string } | null;
  refunds: Refund[];
  refundable: string;
}
/** What was taken off an order: a ready-made discount (its name and code at the time) or a manual one (with the staff's reason). */
export interface OrderDiscount {
  kind: "RULE" | "MANUAL";
  discountId: string | null;
  name: string | null;
  code: string | null;
  /** manual only; orders from before reasons were kept have none */
  reason: string | null;
}

export interface OrderDetail {
  id: string;
  orderNo: string;
  status: OrderStatus;
  priority: Priority;
  source: string;
  clinicalNotes: string | null;
  currency: string;
  createdAt: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdBy: string | null;
  branch: { id: string; code: string; nameAr: string; nameEn: string; addressAr: string; phone: string | null };
  patient: { id: string; patientNo: string; fullNameAr: string; fullNameEn: string | null; sex: Sex | null; birthDate: string | null; phone: string | null };
  referringDoctor: { id: string; doctorNo: string; fullNameAr: string; specialty: string | null } | null;
  subtotal: string;
  discountTotal: string;
  discount: OrderDiscount | null;
  total: string;
  items: {
    id: string;
    testId: string | null;
    packageId: string | null;
    nameAr: string;
    nameEn: string;
    unitPrice: string;
    discount: string;
    status: string;
    tests: { id: string; nameAr: string; nameEn: string; status: string }[];
  }[];
  invoice: {
    id: string;
    invoiceNo: string;
    status: InvoiceStatus;
    subtotal: string;
    discountTotal: string;
    total: string;
    amountPaid: string;
    balanceDue: string;
    issuedAt: string | null;
    voidedAt: string | null;
    payments: Payment[];
  } | null;
  overPlanLimit?: boolean;
}

/** A fresh key per action attempt, so a double click or a retry is recorded once (Idempotency-Key). */
export const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`);

/** How the lab's currency is written next to an amount. */
export const currencyLabel = (code: string) => ({ EGP: "ج.م", SAR: "ر.س", AED: "د.إ", USD: "$" })[code] ?? code;

export interface CashTotals {
  payments: { method: PayMethod; count: number; amount: string }[];
  cashIn: string;
  cashRefunds: string;
  cashExpenses: string;
  cashExpenseCount: number;
  expectedCash: string;
}
export interface CashSession {
  id: string;
  branchId: string;
  status: "OPEN" | "CLOSED" | "RECONCILED";
  openingFloat: string;
  expectedCash: string | null;
  countedCash: string | null;
  variance: string | null;
  openedAt: string;
  closedAt: string | null;
  notes: string | null;
  openedBy: { id: string; fullNameAr: string };
  closedBy: { id: string; fullNameAr: string } | null;
  reconciledAt: string | null;
  reviewNote: string | null;
  reconciledBy: { id: string; fullNameAr: string } | null;
}
export const cashStatusLabel: Record<CashSession["status"], string> = { OPEN: "مفتوحة", CLOSED: "مستنية مراجعة", RECONCILED: "اتراجعت" };

/** The printable closing sheet of one drawer. */
export interface CashSheet extends Omit<CashSession, "expectedCash">, CashTotals {
  lab: { nameAr: string; nameEn: string };
  branch: { nameAr: string; nameEn: string | null };
  cashPayments: {
    id: string;
    paymentNo: string;
    amount: string;
    status: string;
    paidAt: string | null;
    receivedBy: string | null;
    invoiceNo: string;
    order: { id: string; orderNo: string } | null;
    patient: { fullNameAr: string; patientNo: string } | null;
  }[];
  cashRefundList: {
    id: string;
    amount: string;
    reason: string;
    processedAt: string | null;
    approvedBy: string | null;
    requestedBy: string;
    paymentNo: string;
    invoiceNo: string;
    order: { id: string; orderNo: string } | null;
  }[];
  cashExpenseList: {
    id: string;
    expenseNo: string;
    description: string;
    amount: string;
    paidAt: string | null;
    paidBy: string | null;
    approvedBy: string | null;
    category: string;
    supplier: string | null;
  }[];
}

export interface FinanceSummary {
  currency: string;
  timeZone: string;
  from: string;
  to: string;
  branchId: string | null;
  totals: {
    billed: string;
    invoices: number;
    grossBeforeDiscount: string;
    discounts: string;
    collected: string;
    payments: number;
    refunded: string;
    refunds: number;
    net: string;
    expenses: string;
    expenseCount: number;
    /** fees paid to doctors under service contracts; null when the report covers only some branches */
    doctorServices: string | null;
    doctorServiceCount: number | null;
    netAfterExpenses: string;
    payable: string;
    payableCount: number;
    voided: string;
    voidedInvoices: number;
  };
  byMethod: { method: PayMethod; count: number; collected: string; refunded: string; net: string }[];
  daily: { date: string; invoices: number; billed: string; collected: string; refunded: string; net: string; expenses: string; doctorServices: string; netAfterExpenses: string }[];
  byBranch: { branchId: string; nameAr: string; billed: string; collected: string; refunded: string; net: string; expenses: string; netAfterExpenses: string }[];
  byCategory: { categoryId: string; nameAr: string; count: number; amount: string }[];
  byCashier: { userId: string | null; name: string | null; count: number; amount: string; byMethod: Partial<Record<PayMethod, string>> }[];
  topItems: { name: string; kind: "TEST" | "PACKAGE"; count: number; gross: string; discount: string; net: string }[];
}

export interface Receivables {
  currency: string;
  total: string;
  count: number;
  truncated: boolean;
  buckets: { key: "0-7" | "8-30" | "31-90" | "90+"; count: number; amount: string }[];
  invoices: {
    id: string;
    invoiceNo: string;
    branch: string;
    order: { id: string; orderNo: string } | null;
    patient: { id: string; fullNameAr: string; patientNo: string; phone: string | null } | null;
    total: string;
    amountPaid: string;
    balanceDue: string;
    issuedAt: string | null;
    ageDays: number;
  }[];
}
export interface RefundRow {
  id: string;
  amount: string;
  reason: string;
  status: Refund["status"];
  createdAt: string;
  processedAt: string | null;
  requestedBy: { id: string; fullNameAr: string };
  approvedBy: { id: string; fullNameAr: string } | null;
  payment: {
    id: string;
    paymentNo: string;
    method: PayMethod;
    amount: string;
    invoice: { invoiceNo: string; branchId: string; order: { id: string; orderNo: string; patient: { fullNameAr: string; patientNo: string } } | null };
  };
}
/** Today in the lab's time zone, as YYYY-MM-DD. */
export const labToday = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

// --- specimens and results ---

export type SpecimenStatus = "PENDING_COLLECTION" | "COLLECTED" | "IN_TRANSIT" | "RECEIVED" | "REJECTED" | "IN_PROCESS" | "STORED" | "SENT_OUT" | "DISPOSED";
export const specimenStatusLabel: Record<SpecimenStatus, string> = {
  PENDING_COLLECTION: "مستنية السحب",
  COLLECTED: "اتسحبت",
  IN_TRANSIT: "في الطريق للمعمل",
  RECEIVED: "وصلت المعمل",
  REJECTED: "مرفوضة",
  IN_PROCESS: "بتتشغل",
  STORED: "متخزنة",
  SENT_OUT: "اتبعتت لمعمل تاني",
  DISPOSED: "اتخلص منها",
};
export const specimenTone: Record<SpecimenStatus, "quiet" | "ok" | "warn" | "crit" | "info"> = {
  PENDING_COLLECTION: "warn",
  COLLECTED: "info",
  IN_TRANSIT: "info",
  RECEIVED: "ok",
  REJECTED: "crit",
  IN_PROCESS: "ok",
  STORED: "quiet",
  SENT_OUT: "quiet",
  DISPOSED: "quiet",
};
export const specimenEventLabel: Record<string, string> = {
  LABEL_PRINTED: "اتجهز الملصق",
  COLLECTED: "اتسحبت",
  RECEIVED: "اتسلمت في المعمل",
  REJECTED: "اترفضت",
  RECOLLECTION_REQUESTED: "اتطلبت إعادة سحب",
};

type Who = { id: string; fullNameAr: string } | null;
export interface Specimen {
  id: string;
  barcode: string;
  status: SpecimenStatus;
  orderId: string;
  createdAt: string;
  collectedAt: string | null;
  receivedAt: string | null;
  rejectedAt: string | null;
  rejectionNote: string | null;
  recollectionOfId: string | null;
  specimenType: { id: string; code: string; nameAr: string; nameEn: string };
  containerType: { id: string; code: string; nameAr: string; capColor: CapColor | null } | null;
  collectedBy: Who;
  receivedBy: Who;
  rejectedBy: Who;
  collectedAtBranch: { id: string; nameAr: string } | null;
  receivedAtBranch: { id: string; nameAr: string } | null;
  rejectionReason: { id: string; nameAr: string; requiresRecollection: boolean } | null;
  tests: { itemId: string; code: string | null; nameAr: string; nameEn: string }[];
}
export interface OrderSpecimens {
  order: {
    id: string;
    orderNo: string;
    status: OrderStatus;
    priority: Priority;
    branchId: string;
    createdAt: string;
    clinicalNotes: string | null;
    branch: { id: string; nameAr: string };
    patient: { id: string; patientNo: string; fullNameAr: string; fullNameEn: string | null; sex: Sex | null; birthDate: string | null };
  };
  ungrouped: { itemId: string; nameAr: string }[];
  specimens: (Specimen & { events: { id: string; type: string; toStatus: SpecimenStatus | null; at: string; note: string | null; actor: string | null }[] })[];
}
export interface SpecimenRow extends Specimen {
  order: { id: string; orderNo: string; priority: Priority; branch?: { id: string; nameAr: string } };
  patient: { id: string; patientNo: string; fullNameAr: string };
}
export interface RejectionReason {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  requiresRecollection: boolean;
  isActive: boolean;
}

export type ResultStatus = "PENDING" | "ENTERED" | "TECHNICALLY_REVIEWED" | "APPROVED" | "RELEASED" | "AMENDED" | "CANCELLED";
export const resultStatusLabel: Record<ResultStatus, string> = {
  PENDING: "مستنية الإدخال",
  ENTERED: "اتدخلت",
  TECHNICALLY_REVIEWED: "اتراجعت فنياً",
  APPROVED: "اتعتمدت",
  RELEASED: "اتصدرت",
  AMENDED: "اتعدلت بعد الإصدار",
  CANCELLED: "ملغية",
};
export const resultTone: Record<ResultStatus, "quiet" | "ok" | "warn" | "crit" | "info"> = {
  PENDING: "quiet",
  ENTERED: "info",
  TECHNICALLY_REVIEWED: "info",
  APPROVED: "ok",
  RELEASED: "ok",
  AMENDED: "warn",
  CANCELLED: "quiet",
};
export type ResultFlag = "NORMAL" | "LOW" | "HIGH" | "CRITICAL_LOW" | "CRITICAL_HIGH" | "ABNORMAL";
export const flagLabel: Record<ResultFlag, string> = {
  NORMAL: "طبيعي",
  LOW: "منخفض",
  HIGH: "مرتفع",
  CRITICAL_LOW: "منخفض جداً (حرج)",
  CRITICAL_HIGH: "مرتفع جداً (حرج)",
  ABNORMAL: "غير طبيعي",
};
export interface LabResult {
  id: string;
  orderId: string;
  status: ResultStatus;
  value: string | null;
  valueNumeric: string | null;
  valueText: string | null;
  optionId: string | null;
  option: { id: string; valueAr: string; valueEn: string } | null;
  unit: string | null;
  refLow: string | null;
  refHigh: string | null;
  refText: string | null;
  flag: ResultFlag | null;
  isCritical: boolean;
  criticalNotifiedAt: string | null;
  criticalNotifiedTo: string | null;
  criticalNotifiedBy: Who;
  comment: string | null;
  currentVersion: number;
  enteredAt: string | null;
  releasedAt: string | null;
  source: string;
  enteredBy: Who;
  specimen: { id: string; barcode: string; status: SpecimenStatus; receivedAtBranchId: string | null; collectedAt: string | null } | null;
  test: {
    id: string;
    code: string;
    nameAr: string;
    nameEn: string;
    resultType: ResultType;
    decimals: number;
    defaultUnit: string | null;
    calculationFormula: string | null;
    category: { id: string; nameAr: string; nameEn: string } | null;
    testOptions: { id: string; valueAr: string; valueEn: string; isAbnormal: boolean }[];
  };
  returned: { by: string; comment: string | null; at: string; stage: string } | null;
  /** the value the patient was last given for this test in an earlier order the reader may open */
  previous: TrendPoint | null;
  /** an earlier value exists, but only in an order the reader may not open */
  previousElsewhere: boolean;
  lastDecision: { stage: string; decision: string; comment: string | null; version: number; at: string; actor: { id: string; fullNameAr: string } } | null;
}
/** One value the patient was given (released, or amended after release), as the report showed it. */
export interface TrendPoint {
  resultId?: string;
  orderId: string;
  orderNo: string;
  /** when the sample was taken */
  at: string;
  value: string;
  numeric: boolean;
  unit: string | null;
  flag: ResultFlag | null;
  refLow: string | null;
  refHigh: string | null;
  refText: string | null;
}
/** One test over time; a unit change starts a new series. Points oldest first. */
export interface TrendSeries {
  test: { id: string; code: string; nameAr: string; nameEn: string };
  unit: string | null;
  numeric: boolean;
  points: TrendPoint[];
}
/** NO_CONSENT: the patient has not agreed to result messages, so nothing was sent */
export type NoticeOutcome = "SENT" | "FAILED" | "NO_EMAIL" | "NO_CONSENT";
export interface PatientNotice {
  id: string;
  channel: "EMAIL" | "SMS" | "WHATSAPP" | "IN_APP" | "PUSH";
  templateKey: string;
  status: "QUEUED" | "SENT" | "DELIVERED" | "READ" | "FAILED" | "CANCELLED";
  to: string | null;
  createdAt: string;
  sentAt: string | null;
  reportVersion: number | null;
}
export interface ResultSheet {
  order: OrderSpecimens["order"] & { balanceDue: string; patient: { email: string | null; messagesAllowed: boolean } };
  reports: { id: string; version: number; status: "DRAFT" | "FINAL" | "AMENDED" | "REVOKED"; releasedAt: string | null; amendmentReason: string | null }[];
  results: LabResult[];
  notifications: PatientNotice[];
  /** what happened to the patient's email, on the answer to a release or an amendment */
  notice?: NoticeOutcome | null;
}
export interface WorkRow {
  id: string;
  orderNo: string;
  priority: Priority;
  createdAt: string;
  status: OrderStatus;
  branch: { id: string; nameAr: string };
  patient: { id: string; patientNo: string; fullNameAr: string };
  counts: Record<"PENDING" | "ENTERED" | "TECHNICALLY_REVIEWED" | "APPROVED" | "RELEASED", number>;
  atStage: number;
  critical: number;
}

// ---- expenses & suppliers ----
export type ExpenseStatus = "SUBMITTED" | "APPROVED" | "REJECTED" | "PAID";
export const expenseStatusLabel: Record<ExpenseStatus, string> = { SUBMITTED: "مستني اعتماد", APPROVED: "معتمد، لسه متصرفش", REJECTED: "مرفوض", PAID: "اتصرف" };
export const expenseTone: Record<ExpenseStatus, "quiet" | "ok" | "warn" | "crit" | "info"> = { SUBMITTED: "warn", APPROVED: "info", REJECTED: "quiet", PAID: "ok" };
export interface ExpenseCategory {
  id: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
}
export interface Expense {
  id: string;
  expenseNo: string;
  branchId: string;
  description: string;
  amount: string;
  currency: string;
  status: ExpenseStatus;
  incurredOn: string;
  createdAt: string;
  approvedAt: string | null;
  rejectionReason: string | null;
  paidAt: string | null;
  paymentMethod: PayMethod | null;
  paymentReference: string | null;
  cashSessionId: string | null;
  branch: { id: string; nameAr: string };
  category: { id: string; nameAr: string };
  supplier: { id: string; name: string } | null;
  createdBy: { id: string; fullNameAr: string };
  approvedBy: { id: string; fullNameAr: string } | null;
  paidBy: { id: string; fullNameAr: string } | null;
  receipt: { mime: string; fileName: string; sizeBytes: number } | null;
  purchaseOrder: { id: string; poNo: string } | null;
}
export interface ExpensePage {
  items: Expense[];
  page: number;
  pageSize: number;
  total: number;
  totals: Record<ExpenseStatus, { count: number; amount: string }>;
}
export interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  taxNumber: string | null;
  address: string | null;
  isActive: boolean;
  createdAt: string;
  pending: string;
  payable: string;
  paid: string;
}
export interface SupplierStatement extends Supplier {
  expenses: Expense[];
}

// ---------------------------------------------------------------- inventory

export type InventoryCategory = "REAGENT" | "COLLECTION_TUBE" | "MEDICAL_SUPPLY" | "PPE" | "CONSUMABLE" | "CONTROL_MATERIAL" | "OTHER";
export const inventoryCategoryLabel: Record<InventoryCategory, string> = {
  REAGENT: "كواشف",
  COLLECTION_TUBE: "أنابيب سحب",
  MEDICAL_SUPPLY: "مستلزمات طبية",
  PPE: "أدوات وقاية",
  CONSUMABLE: "مستهلكات",
  CONTROL_MATERIAL: "مواد كنترول",
  OTHER: "تاني",
};

export interface InventoryItem {
  id: string;
  sku: string;
  nameAr: string;
  nameEn: string;
  category: InventoryCategory;
  unit: string;
  minStockLevel: string;
  reorderQuantity: string | null;
  trackBatches: boolean;
  isActive: boolean;
}

export interface StockRow {
  item: InventoryItem;
  usable: string;
  expired: string;
  expiringSoon: string;
  nearestExpiry: string | null;
  batches: number;
  low: boolean;
}
export interface StockPage {
  today: string;
  days: number;
  counts: { all: number; low: number; expiring: number; expired: number };
  items: StockRow[];
}

export interface StockBatch {
  id: string;
  batchNo: string | null;
  expiresAt: string | null;
  expired: boolean;
  quantity: string;
  unitCost: string | null;
  receivedAt: string;
  supplier: { id: string; name: string } | null;
  branchId: string;
}

export type MovementType = "RECEIPT" | "ISSUE" | "TRANSFER_OUT" | "TRANSFER_IN" | "ADJUSTMENT_PLUS" | "ADJUSTMENT_MINUS" | "WASTE" | "EXPIRED" | "RETURN_TO_SUPPLIER";
export const movementLabel: Record<MovementType, string> = {
  RECEIPT: "استلام",
  ISSUE: "صرف للاستخدام",
  TRANSFER_OUT: "تحويل لفرع تاني",
  TRANSFER_IN: "تحويل من فرع تاني",
  ADJUSTMENT_PLUS: "تسوية جرد (زيادة)",
  ADJUSTMENT_MINUS: "تسوية جرد (نقص)",
  WASTE: "هالك",
  EXPIRED: "منتهي الصلاحية",
  RETURN_TO_SUPPLIER: "مرتجع للمورد",
};
export const movementIn = (t: MovementType) => t === "RECEIPT" || t === "TRANSFER_IN" || t === "ADJUSTMENT_PLUS";

export interface StockMovement {
  id: string;
  type: MovementType;
  quantity: string;
  unitCost: string | null;
  refType: string | null;
  refId: string | null;
  reason: string | null;
  at: string;
  item: { id: string; sku: string; nameAr: string; unit: string };
  batch: { batchNo: string | null; expiresAt: string | null } | null;
  actor: { id: string; fullNameAr: string };
}

export interface ItemDetail {
  item: InventoryItem;
  today: string;
  usable: string;
  low: boolean;
  batches: StockBatch[];
  movements: StockMovement[];
}

export interface InventoryAlerts {
  today: string;
  days: number;
  total: number;
  branches: {
    branch: { id: string; nameAr: string };
    low: { item: InventoryItem; usable: string }[];
    expiring: (StockBatch & { item: { id: string; sku: string; nameAr: string; unit: string } })[];
  }[];
}

export type PoStatus = "DRAFT" | "SUBMITTED" | "APPROVED" | "PARTIALLY_RECEIVED" | "RECEIVED" | "CANCELLED";
export const poStatusLabel: Record<PoStatus, string> = {
  DRAFT: "مسودة",
  SUBMITTED: "مستني اعتماد",
  APPROVED: "معتمد ومستني الاستلام",
  PARTIALLY_RECEIVED: "اتستلم جزء",
  RECEIVED: "اتستلم",
  CANCELLED: "ملغي",
};
export const poTone: Record<PoStatus, "quiet" | "ok" | "warn" | "crit" | "info"> = {
  DRAFT: "quiet",
  SUBMITTED: "warn",
  APPROVED: "info",
  PARTIALLY_RECEIVED: "info",
  RECEIVED: "ok",
  CANCELLED: "crit",
};

export interface PoLine {
  id: string;
  item: { id: string; sku: string; nameAr: string; unit: string; trackBatches: boolean };
  quantityOrdered: string;
  quantityReceived: string;
  remaining: string;
  unitCost: string;
  lineTotal: string;
  receivedValue: string;
}

export interface PurchaseOrder {
  id: string;
  poNo: string;
  status: PoStatus;
  currency: string;
  total: string;
  receivedValue: string;
  expectedAt: string | null;
  notes: string | null;
  createdAt: string;
  submittedAt: string | null;
  approvedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  receivedAt: string | null;
  supplier: { id: string; name: string; phone: string | null };
  branch: { id: string; nameAr: string };
  branchId: string;
  createdBy: { id: string; fullNameAr: string };
  approvedBy: { id: string; fullNameAr: string } | null;
  cancelledBy: { id: string; fullNameAr: string } | null;
  expense: { id: string; expenseNo: string; status: ExpenseStatus } | null;
  lines: PoLine[];
}
export interface PoPage {
  items: PurchaseOrder[];
  page: number;
  pageSize: number;
  total: number;
  counts: Partial<Record<PoStatus, number>>;
}

// ---- booking & home collection ----

export type AppointmentStatus = "REQUESTED" | "CONFIRMED" | "CHECKED_IN" | "COMPLETED" | "CANCELLED" | "NO_SHOW";
export const appointmentStatusLabel: Record<AppointmentStatus, string> = {
  REQUESTED: "مستني تأكيد",
  CONFIRMED: "محجوز",
  CHECKED_IN: "حضر",
  COMPLETED: "اتسجل طلبه",
  CANCELLED: "ملغي",
  NO_SHOW: "محضرش",
};
export const appointmentTone: Record<AppointmentStatus, "quiet" | "ok" | "warn" | "crit" | "info"> = {
  REQUESTED: "warn",
  CONFIRMED: "info",
  CHECKED_IN: "ok",
  COMPLETED: "quiet",
  CANCELLED: "crit",
  NO_SHOW: "crit",
};
export type VisitStatus = "REQUESTED" | "ASSIGNED" | "ACCEPTED" | "EN_ROUTE" | "ARRIVED" | "COLLECTED" | "DELIVERED_TO_LAB" | "CANCELLED" | "FAILED";
export const visitStatusLabel: Record<VisitStatus, string> = {
  REQUESTED: "مستنية توزيع",
  ASSIGNED: "اتوزعت",
  ACCEPTED: "المندوب وافق",
  EN_ROUTE: "في الطريق",
  ARRIVED: "وصل للمريض",
  COLLECTED: "العينة اتسحبت",
  DELIVERED_TO_LAB: "وصلت المعمل",
  CANCELLED: "ملغية",
  FAILED: "متمتش",
};
export const visitTone: Record<VisitStatus, "quiet" | "ok" | "warn" | "crit" | "info"> = {
  REQUESTED: "warn",
  ASSIGNED: "info",
  ACCEPTED: "info",
  EN_ROUTE: "info",
  ARRIVED: "info",
  COLLECTED: "ok",
  DELIVERED_TO_LAB: "ok",
  CANCELLED: "crit",
  FAILED: "crit",
};
export const weekdayLabel = ["الأحد", "الاتنين", "التلات", "الأربع", "الخميس", "الجمعة", "السبت"];

export interface Appointment {
  id: string;
  appointmentNo: string;
  type: "BRANCH_VISIT" | "HOME_COLLECTION" | "WALK_IN";
  source: "ONLINE" | "PATIENT_APP" | "PHONE" | "WALK_IN" | "DOCTOR_PORTAL";
  status: AppointmentStatus;
  date: string;
  time: string;
  endTime: string;
  scheduledStart: string;
  notes: string | null;
  cancelReason: string | null;
  checkedInAt: string | null;
  branchId: string;
  /** what the patient chose when booking online, priced again when the order is registered */
  requestedItems: { testId?: string; packageId?: string; nameAr: string; price?: string }[] | null;
  quotedTotal: string | null;
  patient: { id: string; patientNo: string; fullNameAr: string; phone: string | null };
  branch: { id: string; nameAr: string };
  order: { id: string; orderNo: string; status: OrderStatus } | null;
  homeVisit: {
    id: string;
    visitNo: string;
    status: VisitStatus;
    addressText: string;
    addressNotes: string | null;
    contactPhone: string;
    latitude: string | null;
    longitude: string | null;
    travelFee: string;
    failureReason: string | null;
    zone: { id: string; nameAr: string };
    collector: { id: string; user: { id: string; fullNameAr: string; phone: string | null } } | null;
    /** late, and while on the way where the collector's phone last was (staff only) */
    live: { late: boolean; position: { latitude: string; longitude: string; at: string; distanceKm: number | null } | null };
  } | null;
}
/** What a patient sees of a home visit: progress, no address or exact position. */
export interface VisitTrack {
  lab: string;
  branch: { nameAr: string; phone: string | null };
  visitNo: string;
  date: string;
  time: string;
  endTime: string;
  status: VisitStatus;
  collector: string | null;
  steps: { assignedAt: string | null; acceptedAt: string | null; enRouteAt: string | null; arrivedAt: string | null; collectedAt: string | null; deliveredAt: string | null };
  late: boolean;
  away: { km: number | null; at: string } | null;
}
export interface TrackLink {
  url: string;
  expiresAt: string;
  message: string;
  whatsappTo: string | null;
}
export interface AppointmentDay {
  date: string;
  items: Appointment[];
  counts: Partial<Record<AppointmentStatus, number>>;
}
export interface Availability {
  date: string;
  open: boolean;
  reason: string | null;
  slotMinutes: number;
  slots: { time: string; endTime: string; capacity: number; booked: number; left: number; past: boolean }[];
}
export interface WorkDay {
  weekday: number;
  opensAt: string;
  closesAt: string;
  slotMinutes: number;
  capacityPerSlot: number;
}
export interface BranchHours {
  branchId: string;
  days: WorkDay[];
  closures: { id: string; date: string; reasonAr: string | null }[];
}
export interface Zone {
  id: string;
  branchId: string;
  nameAr: string;
  nameEn: string;
  districts: string[];
  travelFee: string;
  slotMinutes: number;
  capacityPerSlot: number;
  isActive: boolean;
  branch: { id: string; nameAr: string };
  hours: { weekday: number; opensAt: string; closesAt: string }[];
  collectors: number;
}
export interface Collector {
  id: string;
  maxVisitsPerDay: number;
  isAvailable: boolean;
  vehicleType: string | null;
  user: { id: string; fullNameAr: string; phone: string | null; isActive: boolean };
  zones: { id: string; nameAr: string; branchId: string }[];
  visitsToday?: number;
}
export interface DispatchBoard {
  date: string;
  items: Appointment[];
  counts: Partial<Record<VisitStatus, number>>;
  collectors: (Collector & { visitsToday: number })[];
}
export interface VisitEvent {
  id: string;
  status: VisitStatus;
  note: string | null;
  at: string;
  by: string | null;
}

// ---------------------------------------------------------------- doctors

export interface Doctor {
  id: string;
  doctorNo: string;
  fullNameAr: string;
  fullNameEn: string | null;
  specialty: string | null;
  licenseNo: string | null;
  phone: string | null;
  email: string | null;
  clinicName: string | null;
  clinicAddress: string | null;
  isActive: boolean;
  createdAt: string;
}
/** How a doctor is named on screen and on paper: "د. " and the name. */
export const drName = (name: string) => `د. ${name}`;

export interface ReferralStats {
  doctor: { id: string; doctorNo: string; fullNameAr: string };
  from: string;
  to: string;
  branchId: string | null;
  totals: { orders: number; patients: number; tests: number };
  months: { month: string; orders: number; patients: number; tests: number }[];
  branches: { branchId: string; nameAr: string; orders: number; patients: number }[];
}
export interface ReferralRanking {
  from: string;
  to: string;
  branchId: string | null;
  doctors: { id: string; doctorNo: string; fullNameAr: string; specialty: string | null; isActive: boolean; orders: number; patients: number }[];
  withoutDoctor: { orders: number };
}

export type ContractType = "CONSULTING_SERVICES" | "QUALITY_ADVISORY" | "TRAINING_SERVICES" | "OTHER_DOCUMENTED_SERVICES";
export const contractTypeLabel: Record<ContractType, string> = {
  CONSULTING_SERVICES: "استشارات طبية",
  QUALITY_ADVISORY: "استشارات جودة",
  TRAINING_SERVICES: "تدريب",
  OTHER_DOCUMENTED_SERVICES: "خدمات تانية موثقة",
};
export type FeeBasis = "PER_MONTH" | "PER_SESSION" | "PER_DELIVERABLE";
export const feeBasisLabel: Record<FeeBasis, string> = { PER_MONTH: "في الشهر", PER_SESSION: "للجلسة", PER_DELIVERABLE: "للمخرَج (تقرير أو شغلانة)" };
/** How many units a doctor's invoice covers, counted the Arabic way (شهر واحد، شهرين، 3 شهور، 11 شهر). */
export const feeUnitsLabel: Record<FeeBasis, string> = { PER_MONTH: "عدد الشهور", PER_SESSION: "عدد الجلسات", PER_DELIVERABLE: "عدد المخرجات" };
export function unitsText(n: number, basis: FeeBasis): string {
  const forms: Record<FeeBasis, [string, string, string, string]> = {
    PER_MONTH: ["شهر واحد", "شهرين", "شهور", "شهر"],
    PER_SESSION: ["جلسة واحدة", "جلستين", "جلسات", "جلسة"],
    PER_DELIVERABLE: ["مخرَج واحد", "مخرَجين", "مخرَجات", "مخرَج"],
  };
  const [one, two, few, many] = forms[basis];
  if (n === 1) return one;
  if (n === 2) return two;
  return n <= 10 ? `${n} ${few}` : `${n} ${many}`;
}
export type ContractStatus = "DRAFT" | "UPCOMING" | "ACTIVE" | "EXPIRED" | "TERMINATED";
export const contractStatusLabel: Record<ContractStatus, string> = { DRAFT: "مسودة مستنية اعتماد", UPCOMING: "معتمد ولسه مبدأش", ACTIVE: "ساري", EXPIRED: "خلصت مدته", TERMINATED: "اتنهى" };
export const contractTone: Record<ContractStatus, "quiet" | "ok" | "warn" | "crit" | "info"> = { DRAFT: "warn", UPCOMING: "info", ACTIVE: "ok", EXPIRED: "quiet", TERMINATED: "quiet" };

type Person = { id: string; fullNameAr: string };
export interface DoctorPayment {
  id: string;
  paymentNo: string;
  contractId: string;
  serviceDescription: string;
  servicePeriodStart: string;
  servicePeriodEnd: string;
  units: number;
  supplierInvoiceNo: string;
  amount: string;
  currency: string;
  status: ExpenseStatus;
  approvedAt: string | null;
  rejectionReason: string | null;
  paidAt: string | null;
  paymentMethod: PayMethod | null;
  paymentReference: string | null;
  createdAt: string;
  contract: { id: string; contractNo: string; type: ContractType; feeBasis: FeeBasis; fixedFeeAmount: string; doctor: { id: string; doctorNo: string; fullNameAr: string } };
  invoice: { fileName: string; mime: string; sizeBytes: number };
  createdBy: Person;
  approvedBy: Person | null;
  paidBy: Person | null;
}
export interface ContractRow {
  id: string;
  contractNo: string;
  type: ContractType;
  serviceDescription: string;
  status: ContractStatus;
  expiresInDays: number | null;
  expiringSoon: boolean;
  startDate: string;
  endDate: string | null;
  fixedFeeAmount: string;
  feeCurrency: string;
  feeBasis: FeeBasis;
  approvedAt: string | null;
  terminatedAt: string | null;
  terminationReason: string | null;
  createdAt: string;
  doctor: { id: string; doctorNo: string; fullNameAr: string; specialty: string | null; isActive: boolean };
  createdBy: Person;
  approvedBy: Person | null;
  terminatedBy: Person | null;
}
export interface ContractList {
  today: string;
  items: (ContractRow & { documents: number; payments: { submitted: string; approved: string; paid: string } })[];
  counts: { drafts: number; expiring: number; paymentsToApprove: number; paymentsToPay: number };
}
export interface ContractDetail extends ContractRow {
  documents: { id: string; title: string; createdAt: string; fileName: string; mime: string; sizeBytes: number }[];
  payments: DoctorPayment[];
  totals: { submitted: string; approved: string; paid: string };
}
export interface DoctorPaymentList {
  items: DoctorPayment[];
  totals: Record<ExpenseStatus, { count: number; amount: string }>;
}

// ---------------------------------------------------------------------------------------------------------------
// Ready-made discounts and codes

export type DiscountType = "PERCENT" | "FIXED";
export type DiscountState = "ACTIVE" | "SCHEDULED" | "EXPIRED" | "USED_UP" | "OFF";
export interface DiscountTerms {
  type: DiscountType;
  value: string;
  maxAmount: string | null;
  minSubtotal: string | null;
  oncePerPatient: boolean;
  targets: { testId: string | null; packageId: string | null; code: string; nameAr: string }[];
}
export interface DiscountRule extends DiscountTerms {
  id: string;
  code: string | null;
  nameAr: string;
  nameEn: string | null;
  maxUses: number | null;
  validFrom: string | null;
  validTo: string | null;
  requiresPermission: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  /** live orders that took it (a cancelled order gives its use back) */
  uses: number;
  given: string;
  /** an order used it, so its terms can no longer change */
  locked: boolean;
  state: DiscountState;
}
export interface AvailableDiscount extends DiscountTerms {
  id: string;
  nameAr: string;
  requiresPermission: boolean;
  validTo: string | null;
  remaining: number | null;
}
export interface DiscountLog {
  from: string;
  to: string;
  currency: string;
  totals: { orders: number; amount: string; rule: { orders: number; amount: string }; manual: { orders: number; amount: string } };
  byDiscount: { discountId: string; name: string; code: string | null; orders: number; amount: string }[];
  byStaff: { userId: string | null; name: string | null; orders: number; amount: string; maxPercent: string | null }[];
  rows: {
    items: {
      orderId: string;
      orderNo: string;
      createdAt: string;
      branch: { id: string; code: string; nameAr: string };
      createdBy: string | null;
      kind: "RULE" | "MANUAL";
      discountId: string | null;
      name: string | null;
      code: string | null;
      reason: string | null;
      items: string;
      travelFee: string;
      discount: string;
      total: string;
      percent: string;
    }[];
    page: number;
    pageSize: number;
    total: number;
  };
}

export const discountStateLabel: Record<DiscountState, string> = { ACTIVE: "شغال", SCHEDULED: "لسه مبدأش", EXPIRED: "انتهى", USED_UP: "خلصت مراته", OFF: "موقوف" };
export const discountStateTone: Record<DiscountState, "quiet" | "ok" | "warn" | "crit" | "info"> = { ACTIVE: "ok", SCHEDULED: "info", EXPIRED: "quiet", USED_UP: "warn", OFF: "quiet" };

const plain = (v: string) => v.replace(/\.00$/, "");
/** "15%" or "50 ج.م" */
/** "طلب واحد"، "طلبين"، "5 طلبات"، "12 طلب": Arabic counted nouns change with the number. */
export const orderCount = (n: number) => (n === 1 ? "طلب واحد" : n === 2 ? "طلبين" : n >= 3 && n <= 10 ? `${n} طلبات` : `${n} طلب`);
export const discountValueText = (d: { type: DiscountType; value: string }, cur: string) => (d.type === "PERCENT" ? `${plain(d.value)}%` : `${plain(d.value)} ${cur}`);
/** What a discount covers and its limits, in one line: "15% على كل التحاليل، بحد أقصى 25 ج.م، للطلب من 100 ج.م". */
export function discountTermsText(d: DiscountTerms, cur: string): string {
  const on = d.targets.length ? `على ${d.targets.map((t) => t.nameAr).join(" و")}` : "على كل التحاليل";
  return [
    `${discountValueText(d, cur)} ${on}`,
    d.maxAmount ? `بحد أقصى ${plain(d.maxAmount)} ${cur}` : null,
    d.minSubtotal ? `للطلب من ${plain(d.minSubtotal)} ${cur} أو أكتر` : null,
    d.oncePerPatient ? "مرة واحدة لكل مريض" : null,
  ]
    .filter(Boolean)
    .join("، ");
}

// ---- catalog import (CSV)

export type ImportAction = "CREATE" | "UPDATE" | "UNCHANGED" | "ERROR";
export interface ImportChange {
  field: string;
  label: string;
  from: string | null;
  to: string | null;
}
export interface ImportRow {
  line: number;
  kind: "TEST" | "PACKAGE";
  code: string;
  name: string | null;
  action: ImportAction;
  changes: ImportChange[];
  errors: string[];
  warnings: string[];
}
export interface ImportPlan {
  fileName: string | null;
  encoding: "utf-8" | "utf-16le" | "windows-1256";
  delimiter: "," | ";" | "\t";
  columns: { header: string; label: string | null }[];
  ignored: string[];
  summary: { rows: number; create: number; update: number; unchanged: number; errors: number; priceChanges: number };
  rows: ImportRow[];
  needsReason: boolean;
  fingerprint: string;
}
export interface ImportResult {
  created: number;
  updated: number;
  unchanged: number;
  priceChanges: number;
}

export type CriticalRecipient = "DOCTOR" | "PATIENT" | "NURSE" | "OTHER";
export const recipientText: Record<CriticalRecipient, string> = { DOCTOR: "الطبيب", PATIENT: "المريض", NURSE: "التمريض", OTHER: "حد تاني" };
export type CallMethod = "PHONE" | "IN_PERSON" | "OTHER";
export const methodText: Record<CallMethod, string> = { PHONE: "تليفون", IN_PERSON: "وجهاً لوجه", OTHER: "طريقة تانية" };
export interface CriticalCall {
  id: string;
  recipient: CriticalRecipient;
  name: string;
  phone: string | null;
  method: CallMethod;
  outcome: "REACHED" | "NO_ANSWER";
  readBack: boolean;
  note: string | null;
  at: string;
  by: { id: string; fullNameAr: string };
}
/** A critical value: who to call and every call made about it. */
export interface CriticalItem {
  id: string;
  status: string;
  valueNumeric: string | null;
  valueText: string | null;
  unit: string | null;
  flag: ResultFlag | null;
  refLow: string | null;
  refHigh: string | null;
  criticalLow: string | null;
  criticalHigh: string | null;
  enteredAt: string | null;
  enteredBy: { id: string; fullNameAr: string } | null;
  criticalNotifiedAt: string | null;
  criticalNotifiedTo: string | null;
  criticalNotifiedBy: { id: string; fullNameAr: string } | null;
  criticalEscalatedAt: string | null;
  waitingMin: number;
  overdue: boolean;
  test: { id: string; code: string; nameAr: string; nameEn: string };
  patient: { id: string; patientNo: string; fullNameAr: string; phone: string | null };
  order: { id: string; orderNo: string; branch: { id: string; nameAr: string }; referringDoctor: { id: string; fullNameAr: string; phone: string | null; clinicName: string | null } | null };
  branch: { id: string; nameAr: string };
  calls: CriticalCall[];
}
export interface CriticalSettings {
  escalateAfterMinutes: number;
  emailManagers: boolean;
}
export interface CriticalSummary {
  open: number;
  overdue: number;
  escalateAfterMinutes: number;
}
/** "35 دقيقة" / "ساعة و10 دقايق" */
export const waited = (min: number) => {
  if (min < 1) return "أقل من دقيقة";
  const h = Math.floor(min / 60);
  const m = min % 60;
  const mins = (n: number) => (n === 1 ? "دقيقة" : n === 2 ? "دقيقتين" : n <= 10 ? `${n} دقايق` : `${n} دقيقة`);
  if (!h) return mins(m);
  const hours = h === 1 ? "ساعة" : h === 2 ? "ساعتين" : `${h} ساعات`;
  return m ? `${hours} و${mins(m)}` : hours;
};

export interface LabBranding {
  primaryColor: string | null;
  reportFooterAr: string | null;
  logo: { url: string; fileName: string; mime: string; sizeBytes: number } | null;
}
/** Contrast of a #rrggbb colour against white text (WCAG); the server asks for 4.5 or more. */
export function contrastWithWhite(hex: string): number {
  const ch = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 1.05 / (0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5) + 0.05);
}
