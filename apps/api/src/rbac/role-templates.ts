import { PERMISSIONS } from './permission-catalog.js';

/**
 * System role templates every lab starts with (docs/09 §2). Labs can edit their permissions or create
 * their own roles; system roles cannot be deleted, and OWNER always holds every permission.
 *
 * `mfa`: holders must use two-step verification (docs/09: Owner, Lab Admin, Branch Manager, Supervisor,
 * Authorized Reviewer, Accountant, Inventory Manager). `branchScoped`: assigned per branch.
 */
export interface RoleTemplate {
  key: string;
  nameAr: string;
  nameEn: string;
  branchScoped: boolean;
  mfa: boolean;
  permissions: readonly string[];
}

const ALL = PERMISSIONS.map((p) => p.key);
const except = (...keys: string[]) => ALL.filter((k) => !keys.includes(k));

export const OWNER_ROLE = 'OWNER';

export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  { key: OWNER_ROLE, nameAr: 'صاحب المعمل', nameEn: 'Owner', branchScoped: false, mfa: true, permissions: ALL },
  {
    key: 'LAB_ADMIN',
    nameAr: 'مدير المعمل',
    nameEn: 'Lab admin',
    branchScoped: false,
    mfa: true,
    // everything except clinical sign-off, separated duties and the lab's own platform billing
    permissions: except('results.enter', 'results.review', 'results.approve', 'results.amend', 'catalog.ranges.approve', 'billing.manage'),
  },
  {
    key: 'BRANCH_MANAGER',
    nameAr: 'مدير فرع',
    nameEn: 'Branch manager',
    branchScoped: true,
    mfa: true,
    permissions: [
      'dashboard.view', 'patients.read', 'patients.create', 'patients.update', 'patients.medical', 'patients.notes.read', 'patients.notes.write',
      'patients.consents', 'doctors.read', 'doctors.stats', 'catalog.read', 'catalog.discounts', 'appointments.view', 'appointments.create', 'appointments.manage',
      'appointments.configure', 'homevisits.dispatch', 'orders.read', 'orders.create', 'orders.update', 'orders.cancel', 'specimens.read',
      'specimens.labels', 'specimens.collect', 'specimens.receive', 'reports.read', 'reports.manage', 'finance.view', 'finance.invoices.read',
      'finance.invoices.manage', 'finance.payments.create', 'finance.refunds.request', 'finance.cash', 'finance.cash.review', 'finance.expenses.submit', 'inventory.view', 'inventory.purchase.approve',
      'analytics.view', 'branches.read', 'branches.manage', 'employees.read', 'notifications.view', 'audit.view',
    ],
  },
  {
    key: 'RECEPTION',
    nameAr: 'استقبال',
    nameEn: 'Reception',
    branchScoped: true,
    mfa: false,
    permissions: [
      'dashboard.view', 'patients.read', 'patients.create', 'patients.update', 'patients.notes.read', 'patients.notes.write', 'patients.consents',
      'doctors.read', 'catalog.read', 'appointments.view', 'appointments.create', 'appointments.manage', 'homevisits.dispatch', 'orders.read',
      'orders.create', 'orders.update', 'specimens.read', 'specimens.labels', 'specimens.collect', 'reports.manage', 'finance.invoices.read',
      'finance.invoices.manage', 'finance.payments.create', 'finance.refunds.request', 'finance.cash', 'notifications.view',
    ],
  },
  {
    key: 'TECHNICIAN',
    nameAr: 'فني معمل',
    nameEn: 'Lab technician',
    branchScoped: true,
    mfa: false,
    permissions: [
      'dashboard.view', 'patients.read', 'catalog.read', 'orders.read', 'specimens.read', 'specimens.labels', 'specimens.collect',
      'specimens.receive', 'specimens.reject', 'specimens.store', 'lab.process', 'results.read', 'results.enter', 'reports.read',
      'inventory.view', 'inventory.move', 'notifications.view',
    ],
  },
  {
    key: 'SUPERVISOR',
    nameAr: 'مشرف معمل',
    nameEn: 'Lab supervisor',
    branchScoped: true,
    mfa: true,
    permissions: [
      'dashboard.view', 'patients.read', 'patients.medical', 'patients.notes.read', 'doctors.read', 'catalog.read', 'catalog.ranges.edit',
      'appointments.view', 'orders.read', 'orders.create', 'orders.update', 'specimens.read', 'specimens.labels', 'specimens.collect',
      'specimens.receive', 'specimens.reject', 'specimens.store', 'lab.process', 'lab.instruments', 'results.read', 'results.enter',
      'results.review', 'reports.read', 'inventory.view', 'inventory.manage', 'inventory.move', 'analytics.view', 'notifications.view', 'audit.view',
    ],
  },
  {
    key: 'AUTHORIZED_REVIEWER',
    nameAr: 'المعتمد للنتائج',
    nameEn: 'Authorized reviewer',
    branchScoped: true,
    mfa: true,
    permissions: [
      'dashboard.view', 'patients.read', 'patients.medical', 'patients.notes.read', 'doctors.read', 'catalog.read', 'catalog.ranges.edit',
      'catalog.ranges.approve', 'orders.read', 'specimens.read', 'specimens.reject', 'results.read', 'results.enter', 'results.review',
      'results.approve', 'results.amend', 'reports.read', 'analytics.view', 'notifications.view', 'audit.view',
    ],
  },
  {
    key: 'ACCOUNTANT',
    nameAr: 'محاسب',
    nameEn: 'Accountant',
    branchScoped: false,
    mfa: true,
    permissions: [
      'dashboard.view', 'patients.read', 'doctors.read', 'doctors.contracts.read', 'doctors.stats', 'catalog.read', 'catalog.discounts',
      'appointments.view', 'orders.read', 'finance.view', 'finance.invoices.read', 'finance.invoices.manage', 'finance.payments.create',
      'finance.refunds.request', 'finance.refunds.approve', 'finance.cash', 'finance.cash.review', 'finance.expenses.submit', 'finance.expenses.approve',
      'finance.suppliers', 'inventory.view', 'inventory.purchase.approve', 'analytics.view', 'analytics.export', 'notifications.view', 'audit.view',
    ],
  },
  {
    key: 'COLLECTOR',
    nameAr: 'مندوب سحب',
    nameEn: 'Sample collector',
    branchScoped: true,
    mfa: false,
    permissions: ['patients.read', 'catalog.read', 'orders.read', 'specimens.read', 'specimens.labels', 'specimens.collect', 'finance.payments.create', 'notifications.view'],
  },
  {
    key: 'CUSTOMER_SERVICE',
    nameAr: 'خدمة العملاء',
    nameEn: 'Customer service',
    branchScoped: true,
    mfa: false,
    permissions: [
      'dashboard.view', 'patients.read', 'patients.create', 'patients.update', 'patients.notes.read', 'patients.notes.write', 'patients.consents',
      'doctors.read', 'catalog.read', 'appointments.view', 'appointments.create', 'appointments.manage', 'homevisits.dispatch', 'orders.read',
      'orders.create', 'reports.manage', 'finance.invoices.read', 'notifications.view',
    ],
  },
  {
    key: 'INVENTORY_MANAGER',
    nameAr: 'مسؤول المخزون',
    nameEn: 'Inventory manager',
    branchScoped: true,
    mfa: true,
    permissions: [
      'dashboard.view', 'catalog.read', 'inventory.view', 'inventory.manage', 'inventory.move', 'inventory.purchase', 'inventory.suppliers',
      'finance.expenses.submit', 'analytics.view', 'notifications.view',
    ],
  },
];

export const MFA_ROLE_KEYS = new Set(ROLE_TEMPLATES.filter((r) => r.mfa).map((r) => r.key));
