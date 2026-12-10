import type { FeatureType } from '../generated/prisma/enums.js';

export interface FeatureDef {
  key: string;
  type: FeatureType;
  category: 'limits' | 'modules' | 'features';
  nameAr: string;
  nameEn: string;
  unit?: string;
}

/**
 * Every feature the code can gate (docs/10 §2). Keys are referenced by @RequireFeature / limit checks,
 * so they live in code and are synced to the Feature table at startup. Which plan gets what, and at
 * which price, is data managed in the console — never hardcoded.
 */
export const FEATURES = [
  { key: 'limit.branches', type: 'LIMIT', category: 'limits', nameAr: 'عدد الفروع', nameEn: 'Branches', unit: 'branches' },
  { key: 'limit.users', type: 'LIMIT', category: 'limits', nameAr: 'عدد المستخدمين', nameEn: 'Staff users', unit: 'users' },
  { key: 'limit.orders_monthly', type: 'LIMIT', category: 'limits', nameAr: 'الطلبات في الشهر', nameEn: 'Orders per month', unit: 'orders/month' },
  { key: 'limit.patient_accounts', type: 'LIMIT', category: 'limits', nameAr: 'حسابات المرضى', nameEn: 'Patient accounts', unit: 'accounts' },
  { key: 'limit.storage_gb', type: 'LIMIT', category: 'limits', nameAr: 'مساحة التخزين', nameEn: 'Storage', unit: 'GB' },
  { key: 'limit.api_calls_monthly', type: 'LIMIT', category: 'limits', nameAr: 'طلبات الـ API في الشهر', nameEn: 'API calls per month', unit: 'calls/month' },
  { key: 'module.online_booking', type: 'BOOLEAN', category: 'modules', nameAr: 'الحجز أونلاين وبوابة المريض', nameEn: 'Online booking & patient portal' },
  { key: 'module.home_collection', type: 'BOOLEAN', category: 'modules', nameAr: 'الزيارات المنزلية', nameEn: 'Home collection' },
  { key: 'module.lims_advanced', type: 'BOOLEAN', category: 'modules', nameAr: 'تشغيل المعمل المتقدم', nameEn: 'Advanced LIMS' },
  { key: 'module.inventory', type: 'BOOLEAN', category: 'modules', nameAr: 'المخزون والمشتريات', nameEn: 'Inventory & purchasing' },
  { key: 'module.finance_advanced', type: 'BOOLEAN', category: 'modules', nameAr: 'الحسابات المتقدمة', nameEn: 'Advanced finance' },
  { key: 'module.doctor_portal', type: 'BOOLEAN', category: 'modules', nameAr: 'بوابة الأطباء', nameEn: 'Doctor portal' },
  { key: 'module.patient_app', type: 'BOOLEAN', category: 'modules', nameAr: 'تطبيق المريض', nameEn: 'Patient app' },
  { key: 'feature.white_label', type: 'BOOLEAN', category: 'features', nameAr: 'هوية المعمل الكاملة', nameEn: 'White label' },
  { key: 'feature.remove_powered_by', type: 'BOOLEAN', category: 'features', nameAr: 'إخفاء "بواسطة LabFlow"', nameEn: 'Remove "Powered by"' },
  { key: 'feature.custom_domain', type: 'BOOLEAN', category: 'features', nameAr: 'دومين خاص', nameEn: 'Custom domain' },
  { key: 'feature.advanced_analytics', type: 'BOOLEAN', category: 'features', nameAr: 'تحليلات متقدمة', nameEn: 'Advanced analytics' },
  { key: 'feature.api_access', type: 'BOOLEAN', category: 'features', nameAr: 'مفاتيح API', nameEn: 'API access' },
  { key: 'feature.instrument_integration', type: 'BOOLEAN', category: 'features', nameAr: 'ربط الأجهزة', nameEn: 'Instrument integration' },
  { key: 'feature.online_payments', type: 'BOOLEAN', category: 'features', nameAr: 'الدفع أونلاين للمرضى', nameEn: 'Online patient payments' },
  { key: 'feature.whatsapp', type: 'BOOLEAN', category: 'features', nameAr: 'واتساب', nameEn: 'WhatsApp' },
  { key: 'feature.sso', type: 'BOOLEAN', category: 'features', nameAr: 'دخول موحد للمؤسسات', nameEn: 'Single sign-on' },
] as const satisfies readonly FeatureDef[];

export type FeatureKey = (typeof FEATURES)[number]['key'];
export type LimitKey = Extract<FeatureKey, `limit.${string}`>;
export type BooleanKey = Exclude<FeatureKey, LimitKey>;
export const FEATURE_KEYS = new Set<string>(FEATURES.map((f) => f.key));
