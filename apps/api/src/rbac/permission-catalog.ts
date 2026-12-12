/**
 * Every permission the code can check (docs/09 §5). Keys live in code because guards reference them;
 * they are synced to the Permission table at startup. Which role holds which permission is tenant data.
 *
 * `sensitive` permissions need an MFA-verified session from the last 12 hours (docs/09 §5, docs/11).
 */
export interface PermissionDef {
  key: string;
  module: string;
  descriptionAr: string;
  descriptionEn: string;
  sensitive?: boolean;
}

const p = (key: string, descriptionAr: string, descriptionEn: string, sensitive = false): PermissionDef => ({
  key,
  module: key.split('.')[0]!,
  descriptionAr,
  descriptionEn,
  sensitive,
});

export const PERMISSIONS: readonly PermissionDef[] = [
  p('dashboard.view', 'عرض لوحة المعمل', 'View dashboard'),

  p('patients.read', 'عرض بيانات المرضى', 'View patients'),
  p('patients.create', 'تسجيل مرضى جدد', 'Register patients'),
  p('patients.update', 'تعديل بيانات المرضى', 'Edit patients'),
  p('patients.merge', 'دمج ملفات المرضى المكررة', 'Merge duplicate patients'),
  p('patients.medical', 'عرض الملف الطبي للمريض', 'View medical profile'),
  p('patients.notes.read', 'قراءة الملاحظات الداخلية', 'Read internal notes'),
  p('patients.notes.write', 'كتابة الملاحظات الداخلية', 'Write internal notes'),
  p('patients.consents', 'إدارة موافقات المرضى', 'Manage patient consents'),
  p('privacy.manage', 'طلبات تصدير أو مسح بيانات المرضى', 'Privacy requests (export/erasure)', true),

  p('doctors.read', 'عرض دليل الأطباء', 'View doctors directory'),
  p('doctors.manage', 'إدارة دليل الأطباء', 'Manage doctors'),
  p('doctors.stats', 'إحصائيات تحويل الأطباء', 'Doctor referral statistics'),
  p('doctors.contracts.read', 'عرض عقود ومستحقات خدمات الأطباء', 'View doctor service contracts'),
  p('doctors.contracts.manage', 'إدارة عقود ومستحقات خدمات الأطباء', 'Manage doctor service contracts', true),

  p('catalog.read', 'عرض دليل التحاليل', 'View test catalog'),
  p('catalog.update', 'تعديل دليل التحاليل', 'Edit test catalog'),
  p('catalog.pricing', 'تعديل الأسعار', 'Edit prices'),
  p('catalog.discounts', 'الخصومات الجاهزة وأكوادها، وخصم أكبر من الحد العادي', 'Ready-made discounts and codes, and discounts above the default limit'),
  p('catalog.ranges.edit', 'كتابة مسودة القيم المرجعية', 'Draft reference ranges'),
  p('catalog.ranges.approve', 'اعتماد القيم المرجعية', 'Approve reference ranges', true),

  p('appointments.view', 'عرض المواعيد', 'View appointments'),
  p('appointments.create', 'حجز مواعيد', 'Create appointments'),
  p('appointments.manage', 'إدارة المواعيد', 'Manage appointments'),
  p('appointments.configure', 'ضبط الأوقات والسعة', 'Configure slots and capacity'),
  p('homevisits.dispatch', 'توزيع الزيارات المنزلية', 'Dispatch home visits'),
  p('homevisits.configure', 'ضبط مناطق الزيارات المنزلية', 'Configure home collection'),

  p('orders.read', 'عرض الطلبات', 'View orders'),
  p('orders.create', 'إنشاء طلبات', 'Create orders'),
  p('orders.update', 'تعديل الطلبات', 'Edit orders'),
  p('orders.cancel', 'إلغاء الطلبات', 'Cancel orders'),

  p('specimens.read', 'عرض العينات', 'View specimens'),
  p('specimens.labels', 'طباعة ملصقات العينات', 'Print specimen labels'),
  p('specimens.collect', 'سحب العينات', 'Collect specimens'),
  p('specimens.receive', 'استلام العينات في المعمل', 'Receive specimens'),
  p('specimens.reject', 'رفض عينة وطلب إعادة سحب', 'Reject specimens'),
  p('specimens.store', 'تخزين العينات', 'Store specimens'),
  p('lab.process', 'تشغيل العينات في المعمل', 'Process specimens'),
  p('lab.instruments', 'إدارة الأجهزة', 'Manage instruments'),

  p('results.read', 'عرض النتائج', 'View results'),
  p('results.enter', 'إدخال النتائج', 'Enter results'),
  p('results.review', 'المراجعة الفنية للنتائج', 'Technical review'),
  p('results.approve', 'اعتماد النتائج وإصدارها', 'Authorize and release results', true),
  p('results.amend', 'تعديل نتيجة بعد إصدارها', 'Amend released results', true),
  p('reports.read', 'عرض وتنزيل التقارير', 'View and download reports'),
  p('reports.manage', 'إعادة إرسال وإدارة التقارير', 'Resend and manage reports'),

  p('finance.view', 'عرض الماليات', 'View finance'),
  p('finance.invoices.read', 'عرض الفواتير', 'View invoices'),
  p('finance.invoices.manage', 'إدارة الفواتير', 'Manage invoices'),
  p('finance.payments.create', 'تسجيل مدفوعات', 'Record payments'),
  p('finance.refunds.request', 'طلب استرداد', 'Request refunds'),
  p('finance.refunds.approve', 'اعتماد الاسترداد', 'Approve refunds', true),
  p('finance.cash', 'الخزنة والتقفيل اليومي', 'Cash sessions and daily closing'),
  p('finance.cash.review', 'مراجعة واعتماد تقفيل الخزنة', 'Review and sign off cash closings', true),
  p('finance.expenses.submit', 'تسجيل مصروفات', 'Submit expenses'),
  p('finance.expenses.approve', 'اعتماد المصروفات', 'Approve expenses', true),
  p('finance.suppliers', 'مدفوعات الموردين', 'Supplier payments'),

  p('inventory.view', 'عرض المخزون', 'View inventory'),
  p('inventory.manage', 'إدارة المخزون', 'Manage inventory'),
  p('inventory.move', 'صرف وتحويل المخزون', 'Issue and transfer stock'),
  p('inventory.purchase', 'أوامر الشراء', 'Purchase orders'),
  p('inventory.purchase.approve', 'اعتماد أوامر الشراء', 'Approve purchase orders'),
  p('inventory.suppliers', 'إدارة الموردين', 'Manage suppliers'),

  p('analytics.view', 'عرض التحليلات', 'View analytics'),
  p('analytics.export', 'تصدير التقارير', 'Export analytics'),

  p('branches.read', 'عرض الفروع', 'View branches'),
  p('branches.manage', 'إضافة وتعديل الفروع', 'Manage branches'),
  p('employees.read', 'عرض الموظفين', 'View employees'),
  p('employees.manage', 'إضافة وتعديل الموظفين', 'Manage employees'),
  p('roles.manage', 'إدارة الأدوار والصلاحيات', 'Manage roles and permissions', true),

  p('notifications.view', 'عرض الإشعارات', 'View notifications'),
  p('notifications.manage', 'إعداد الإشعارات', 'Manage notifications'),
  p('integrations.manage', 'الربط ومفاتيح API', 'Integrations and API keys', true),
  p('settings.manage', 'إعدادات المعمل', 'Lab settings'),
  p('settings.branding', 'هوية المعمل', 'Branding'),
  p('settings.domains', 'الدومينات', 'Domains'),
  p('billing.manage', 'الاشتراك والدفع للمنصة', 'Subscription and billing', true),
  p('audit.view', 'عرض سجل العمليات', 'View audit log'),
  p('audit.export', 'تصدير سجل العمليات', 'Export audit log'),
];

export const PERMISSION_KEYS = new Set(PERMISSIONS.map((x) => x.key));
export const SENSITIVE = new Set(PERMISSIONS.filter((x) => x.sensitive).map((x) => x.key));
export type PermissionKey = string;

/** Sensitive permissions require MFA verified within this window. */
export const SENSITIVE_MFA_WINDOW_MS = 12 * 3600_000;
