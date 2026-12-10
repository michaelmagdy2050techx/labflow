# 07 — Frontend Sitemap

One Next.js 16 application serves every web surface. `proxy.ts` (Next 16 middleware) reads the host:

| Host | Surfaces mounted |
| --- | --- |
| `labflow.app` (marketing) | Product site, pricing (from plans API), lab registration |
| `console.labflow.app` | Platform console only |
| `{slug}.labflow.app` or a verified custom domain | Lab public site & patient portal, lab admin (`/admin`), doctor portal (`/doctor`) |

Locale prefix on every route: `/ar/...` (RTL) and `/en/...` (LTR); default from tenant settings, user
preference persisted. Theme tokens (colors, logo, favicon, names) are loaded server-side per tenant and
injected as CSS variables — no tenant branding in code. Dark mode via `class` strategy on all surfaces.

## 1. Directory structure

```
apps/web/src/
├─ app/[locale]/
│  ├─ (marketing)/            labflow.app
│  ├─ (platform-admin)/       console.labflow.app
│  ├─ (tenant-public)/        lab site + patient portal
│  ├─ (tenant-admin)/admin/   lab dashboard
│  ├─ (doctor-portal)/doctor/
│  ├─ login/  register/       context-aware (platform, staff, patient, doctor)
│  └─ r/[token]/              secure result link
├─ components/                layout shells, data table, forms, charts, empty/error/loading states
├─ modules/                   feature folders mirroring API modules (patients, results, finance…)
├─ hooks/  services/  lib/    api-client, query keys, permissions helpers, formatting (money, dates, ar/en)
├─ providers/                 QueryClient, theme (tenant + dark mode), i18n, auth/session, socket
├─ stores/                    Zustand: UI state only (sidebar, active branch, label printer, cart)
├─ types/  styles/
└─ proxy.ts                   host → surface/tenant resolution, locale, security headers
```

Navigation items are generated from a single registry that declares, for each item, its required
permission(s) and feature key, so menus never show a page the user cannot open; the API still enforces both.

## 2. Marketing site (`labflow.app`)

| Route | Page |
| --- | --- |
| `/` | Product overview |
| `/pricing` | Plans and feature comparison (from the plans API) |
| `/register` | Lab registration wizard: lab details → owner account (email + phone OTP) → plan & billing interval → review & submit |
| `/register/status` | Registration pending approval / rejected / approved (link to the lab's subdomain) |
| `/legal/terms`, `/legal/privacy` | Platform policies (versioned) |

## 3. Platform console (`console.labflow.app`)

| Route | Page | Platform roles |
| --- | --- | --- |
| `/login`, `/login/mfa` | Platform login with mandatory TOTP | all |
| `/` | Analytics: labs by status, MRR, ARR, renewals, churn, plan distribution, storage/API usage, activity | all |
| `/tenants` | Tenants table: status, plan, usage, filters | all |
| `/tenants/registrations` | Pending registrations → approve / reject with reason | SUPER_ADMIN |
| `/tenants/new` | Create tenant manually | SUPER_ADMIN |
| `/tenants/[id]` | Overview, profile, status actions (activate/suspend/schedule deletion) | SUPER_ADMIN; others read |
| `/tenants/[id]/subscription` | Plan, period, change plan, cancel, grace, overrides | SUPER_ADMIN, BILLING |
| `/tenants/[id]/invoices` | Subscription invoices & payments, record manual payment | SUPER_ADMIN, BILLING |
| `/tenants/[id]/domains` | Subdomain, custom domains, verification status | SUPER_ADMIN, SUPPORT |
| `/tenants/[id]/usage` | Orders, users, storage, API usage vs limits | all |
| `/tenants/[id]/activity` | Tenant activity summary (no PHI) | all |
| `/tenants/[id]/support` | Request & start impersonation (reason, ticket, duration) | SUPPORT, SUPER_ADMIN |
| `/plans` | Plans list | SUPER_ADMIN |
| `/plans/[id]` | Prices (monthly/annual, per currency), trial, entitlements matrix (toggle features, set limits) | SUPER_ADMIN |
| `/features` | Feature catalog (descriptions shown on pricing page) | SUPER_ADMIN |
| `/billing` | All subscription invoices, overdue, failed payments | BILLING, SUPER_ADMIN |
| `/settings/general` | Platform name, logo, colors, default language, currencies | SUPER_ADMIN |
| `/settings/integrations` | Platform email/SMS/payment providers (test connection) | SUPER_ADMIN |
| `/settings/legal` | Terms/privacy versions | SUPER_ADMIN |
| `/users` | Platform users and roles | SUPER_ADMIN |
| `/audit` | Platform audit log | SUPER_ADMIN |

## 4. Lab public site & patient portal (`{slug}.labflow.app`)

| Route | Page |
| --- | --- |
| `/` | Lab home: hero, test search, packages, home collection, branches, contact (all tenant content) |
| `/tests`, `/tests/[slug]` | Catalog and test page (price, preparation, turnaround, specimen) — SEO with tenant metadata, schema.org |
| `/packages`, `/packages/[slug]` | Packages, panels, profiles |
| `/branches`, `/branches/[id]` | Branches, hours, map |
| `/book` | Booking: cart → branch or home (map pin, zone fee) → slot → patient/family member → payment method → OTP → confirm |
| `/book/confirmation/[no]` | Confirmation, preparation instructions, add to calendar |
| `/book/pay/[no]` | Online payment return page |
| `/track` | Track booking by number + OTP |
| `/login`, `/login/verify` | Patient OTP login |
| `/portal` | My health file: family switcher, upcoming bookings, latest results |
| `/portal/bookings`, `/portal/bookings/[id]` | History, reschedule, cancel (policy), invoices & receipts |
| `/portal/results`, `/portal/results/[id]` | Released results, PDF, trends per test & unit, share with doctor (consent) |
| `/portal/home-visits/[id]` | Live tracking of the collector |
| `/portal/family` | Add/edit/remove family members |
| `/portal/payments` | Payment history, outstanding balances |
| `/portal/privacy` | Consents (marketing, doctor access), data export, erasure request |
| `/portal/notifications` | In-app inbox |
| `/r/[token]` | Secure result link → OTP → result |
| `/verify/[code]` | Report authenticity check (QR) — shows lab, date, status; no values |
| `/legal/terms`, `/legal/privacy` | Lab's patient-facing policies |

## 5. Lab admin (`{slug}.labflow.app/admin`)

Features in **bold** are plan-gated; items appear only with the permission noted.

| Route | Page | Permission |
| --- | --- | --- |
| `/admin` | Overview dashboard (branch filter; widgets per permission) | `dashboard.view` |
| `/admin/patients`, `/admin/patients/new`, `/admin/patients/[id]` | Patient list, registration, profile (history tabs: appointments, orders, results, payments, home visits, notes, consents) | `patients.*` |
| `/admin/patients/[id]/family` | Family accounts | `patients.update` |
| `/admin/doctors`, `/admin/doctors/[id]` | Directory, portal access, referral statistics | `doctors.*` |
| `/admin/doctors/[id]/contracts`, `/admin/contracts/[id]` | Contracts, documents, documented service payments | `doctors.contracts.*` |
| `/admin/catalog/tests`, `/admin/catalog/tests/[id]` | Tests (general, specimen, pricing & branch availability, reference ranges with review, options, price history) | `catalog.*` / `catalog.ranges.approve` |
| `/admin/catalog/categories` · `/specimen-types` · `/containers` | Lookups | `catalog.update` |
| `/admin/catalog/packages`, `/[id]` | Packages, panels, profiles | `catalog.update` |
| `/admin/catalog/discounts` | Discounts & promo codes | `catalog.discounts` |
| `/admin/appointments` | Calendar (day/week/resource views) and list | `appointments.view` |
| `/admin/appointments/slots` | Slot rules & capacity by branch/zone, closures | `appointments.configure` |
| `/admin/appointments/walk-in` | Fast walk-in registration → order → payment → labels | `orders.create` |
| `/admin/orders`, `/admin/orders/[id]` | Orders, items, specimens, results, invoice, timeline | `orders.*` |
| `/admin/home-collection` | Dispatch board (map + list), assign/reassign | **home_collection**, `homevisits.dispatch` |
| `/admin/home-collection/zones` | Coverage zones (map polygon editor), fees, hours, capacity | `homevisits.configure` |
| `/admin/collectors`, `/[id]` | Collectors, shifts, zones, performance | `homevisits.configure` |
| `/admin/specimens` | Specimen tracking, reception scan station, rejection, recollection | `specimens.*` |
| `/admin/specimens/labels` | Barcode label printing (batch reprint) | `specimens.labels` |
| `/admin/lab/worklists` | Worklists by section/instrument, processing states | `lab.process` |
| `/admin/lab/results/entry` | Result entry grid (keyboard-first, instrument values, flags, critical) | `results.enter` |
| `/admin/lab/results/review` | Technical review queue | `results.review` |
| `/admin/lab/results/approval` | Authorized approval & release queue | `results.approve` |
| `/admin/lab/reports` | Reports, versions, amendments, re-send | `reports.*` |
| `/admin/lab/instruments` | Instruments, test mappings, gateway status | **instrument_integration**, `lab.instruments` |
| `/admin/finance` | Finance overview | `finance.view` |
| `/admin/finance/invoices`, `/[id]` | Invoices, payments, refunds | `finance.invoices.*` |
| `/admin/finance/cash` | Cash sessions & daily closing | `finance.cash` |
| `/admin/finance/expenses` | Expenses, categories, approval | `finance.expenses.*` |
| `/admin/finance/balances` | Outstanding balances | `finance.view` |
| `/admin/inventory` | Stock overview, low stock, expiring | **inventory**, `inventory.view` |
| `/admin/inventory/items`, `/batches`, `/movements`, `/warehouses` | Inventory management | `inventory.*` |
| `/admin/inventory/purchase-orders`, `/[id]` | Purchase orders & receiving | `inventory.purchase` |
| `/admin/inventory/suppliers`, `/[id]` | Suppliers and supplier payments | `inventory.suppliers` |
| `/admin/reports` | Operational, financial, commercial, referral analytics | `analytics.view` (**advanced_analytics** for advanced tabs) |
| `/admin/branches`, `/[id]` | Branches, hours, closures, warehouses, storage locations | `branches.*` |
| `/admin/employees`, `/[id]` | Employees, invitations, branch assignments, MFA status | `employees.*` |
| `/admin/roles`, `/[id]` | Roles & permissions matrix (from templates or custom) | `roles.*` |
| `/admin/notifications` | Templates (WhatsApp/SMS/email, ar/en), delivery log | `notifications.*` |
| `/admin/integrations` | WhatsApp, SMS, email, push, maps, payment gateways — credentials & test | `integrations.manage` |
| `/admin/audit` | Audit log search & export | `audit.view` |
| `/admin/settings/profile` | Lab profile, contact, addresses | `settings.manage` |
| `/admin/settings/branding` | Logo, favicon, colors (live preview), report header/footer | **white_label**, `settings.branding` |
| `/admin/settings/domains` | Subdomain, custom domains & DNS instructions | **custom_domain**, `settings.domains` |
| `/admin/settings/policies` | Booking/cancellation policy, payment methods, result link validity, retention | `settings.manage` |
| `/admin/settings/legal` | Patient-facing privacy/terms versions | `settings.manage` |
| `/admin/settings/subscription` | Current plan, usage vs limits, upgrade/downgrade, invoices, payment | owner / `billing.manage` |
| `/admin/settings/api-keys` | API keys | **api_access**, `integrations.manage` |
| `/admin/settings/support-access` | Allow/deny platform support access; past sessions | owner |
| `/admin/me` | Profile, password, MFA, sessions | self |

## 6. Doctor portal (`{slug}.labflow.app/doctor`)

| Route | Page |
| --- | --- |
| `/doctor/login` | Email/phone + password + OTP |
| `/doctor` | Overview: recent requests, results ready |
| `/doctor/requests/new` | Electronic lab request (patient lookup/registration, tests, clinical notes) |
| `/doctor/requests` | Requests and status |
| `/doctor/patients`, `/[id]` | Patients who granted access; results (released only) |
| `/doctor/referrals` | Referral statistics (counts by month/branch) |
| `/doctor/contracts` | Own contracts (read-only) |
| `/doctor/profile` | Profile, password, MFA |

## 7. Mobile apps (phase 7)

**Patient app** (Expo, white-labelled per tenant at runtime): onboarding (lab code/QR), OTP login, home,
catalog & booking, home-collection request with map pin, live tracking, results & trends, family, payments,
notifications (FCM), privacy & consents.

**Collector app** (Expo): login + MFA, today's tasks (list & map), task details (patient name, address, phone,
tests, tubes — no results), accept, navigate (deep link to Google Maps), arrived, barcode scan & specimen
registration, collected, hand-over to lab with branch scan, history, offline queue with sync.

## 8. UX principles

- Mobile-first for patient and collector surfaces; dashboards responsive down to tablet; tables collapse to cards on phones.
- Every list: search, filters, sort, pagination, empty state with the next action, skeleton loading, retry on error.
- Forms: React Hook Form + shared Zod schemas, inline errors in the active language, unsaved-changes guard.
- Accessibility: WCAG 2.1 AA, visible focus, 44 px targets, labelled icons, charts with text equivalents.
- Destructive or medical-critical actions (approve, release, refund, delete) require a confirm step; sensitive ones require recent MFA.
