# 01 — Product Requirements Document (PRD)

**Product:** LabFlow (working name — the platform name, logo and colors are configuration, not code)
**Type:** Commercial multi-tenant SaaS for independent medical laboratories
**Status:** Draft for approval

---

## 1. Problem and opportunity

Independent laboratories in Egypt and the region run on a patchwork of desktop LIS software, paper
registers, WhatsApp groups and spreadsheets. Patients cannot book online, results are handed over on
paper or sent as unprotected PDFs over WhatsApp, home collection is coordinated by phone, and owners
have no reliable view of revenue, stock or branch performance.

LabFlow sells each laboratory a complete, branded, online operation — booking, home collection,
laboratory workflow, secure results, finance and inventory — as a monthly or annual subscription,
without the laboratory running any servers.

## 2. Users and personas

| Persona | Where they work | Primary jobs |
| --- | --- | --- |
| **Platform owner / Super Admin** | Platform console | Approve laboratories, manage plans and subscriptions, monitor revenue and health, support tenants |
| **Platform support / billing staff** | Platform console | Help tenants (audited impersonation), collect subscription payments |
| **Laboratory owner** | Lab admin | Subscribe, configure branding and domains, see the whole business |
| **Laboratory admin** | Lab admin | Configure branches, tests, prices, staff, roles, integrations |
| **Branch manager** | Lab admin | Run one or more branches: schedule, staff, daily closing, branch reports |
| **Receptionist / customer service** | Lab admin | Register patients and walk-ins, book, collect payment, hand over results |
| **Collector** | Collector mobile app | Home visits: navigate, collect, scan barcodes, deliver specimens |
| **Technician** | Lab admin (LIMS) | Receive specimens, process, enter results |
| **Laboratory supervisor** | Lab admin (LIMS) | Technical review, specimen rejection, workflow control |
| **Authorized result reviewer** | Lab admin (LIMS) | Final medical approval and release of results |
| **Accountant** | Lab admin (Finance) | Invoices, refunds, expenses, closings, financial reports |
| **Inventory manager** | Lab admin (Inventory) | Stock, batches, expiry, purchase orders, suppliers |
| **Doctor** | Doctor portal | Request tests, see results of consenting patients, referral statistics |
| **Patient** | Patient portal / patient app | Book, pay, track, receive and understand results, manage family |

## 3. Goals and non-goals

### Goals (v1.0 commercial release)

1. A laboratory can sign up, be approved, configure its brand and go live on its own subdomain in under one day, without help from the platform owner.
2. Complete data isolation between laboratories, proven by automated cross-tenant attack tests that run on every change.
3. End-to-end operation from online booking to released, authorized result delivered securely to the patient.
4. Plans and features fully configurable by the platform owner without code changes.
5. Arabic (RTL) and English (LTR) across every web and mobile surface.

### Non-goals (v1.0)

- Insurance claims processing and payer integrations (data model leaves room; not built).
- Electronic medical records beyond what a laboratory needs (no prescriptions, no clinical notes beyond lab context).
- Automated medical interpretation or diagnosis. Results show reference ranges and flags only.
- Doctor referral commissions of any kind (see §6.9 — explicitly prohibited).
- Hosting on the laboratory's own servers (on-premise) — SaaS only for v1.0.

## 4. Success metrics

| Metric | Target |
| --- | --- |
| Time from registration to first live booking | < 24 h |
| Patient booking completion on mobile | < 60 s for a single test |
| Cross-tenant access findings in security tests | 0 |
| Result release → patient notified | < 2 min (p95) |
| Platform availability | 99.9 % monthly |
| API p95 latency (read endpoints) | < 300 ms |

## 5. Platform (SaaS owner) requirements

### 5.1 Tenant lifecycle

| ID | Requirement |
| --- | --- |
| PLT-1 | Laboratories self-register (lab details, owner account, chosen plan). Registration creates a tenant in `PENDING_APPROVAL`. |
| PLT-2 | Platform admin can create a tenant manually (sales-led onboarding). |
| PLT-3 | Approve or reject registrations with a reason; approval starts the trial or the paid subscription. |
| PLT-4 | Activate, suspend (with reason, read-only or full lock) and reactivate tenants. |
| PLT-5 | Delete tenants only through a retention workflow: scheduled deletion, export offered, hard delete after the retention period, audit kept. |
| PLT-6 | View tenant profile, activity, usage (orders, users, storage, API calls) and subscription. |
| PLT-7 | Support impersonation only through a request → reason/ticket → time-limited, read-only-by-default session, visible to the tenant and fully audited. Tenants can disable support access. |
| PLT-8 | Manage tenant subdomains and custom domains (verification status, primary domain, TLS status). |

### 5.2 Subscriptions and billing

| ID | Requirement |
| --- | --- |
| SUB-1 | Create/edit plans with monthly and annual prices per currency, trial length and visibility. |
| SUB-2 | Plan entitlements (features on/off and numeric limits) are data, edited in the console. |
| SUB-3 | Free trials with automatic expiry; reminders before expiry. |
| SUB-4 | Renewal, cancellation (immediate or at period end), grace period, automatic suspension after grace. |
| SUB-5 | Upgrade (immediate, prorated) and downgrade (at period end, blocked if current usage exceeds the target plan's limits, with a clear explanation). |
| SUB-6 | Subscription invoices with sequential numbers, payment history, manual payment recording (bank transfer) and online payment through a gateway adapter. |
| SUB-7 | Per-tenant entitlement overrides for enterprise deals (with reason, expiry, audit). |

### 5.3 Platform analytics

Total, active, trial and suspended laboratories; MRR and ARR; renewals; churn rate; plan distribution;
storage and API usage; platform activity over time.

### 5.4 Platform settings

Platform name, logo, colors, default language, supported currencies, email/SMS/payment provider
configuration for platform-level messages and subscription billing, terms and privacy policy versions.

## 6. Laboratory (tenant) requirements

### 6.1 Overview dashboard

Today's appointments, walk-ins, home visits, specimens by stage, results awaiting review/approval,
critical results not yet acknowledged, revenue, outstanding balances, low stock and expiring batches —
filtered by branch and limited to what the viewer's permissions allow.

### 6.2 White-label

Lab name (Arabic and English), logo, favicon, primary/secondary/accent colors, contact details,
addresses, report header/footer, email and WhatsApp templates, subdomain and (plan permitting) custom
domain. The platform's own brand never appears on tenant-facing surfaces except an optional "Powered
by" line that plans can remove.

### 6.3 Patients and families

Registration (staff or self with OTP), tenant-unique patient number, demographics, medical history
fields relevant to laboratory testing, family members (one person can belong to several family
accounts), history of appointments, orders, reports, payments and home visits, internal notes visible
only with a dedicated permission, consents (data processing, marketing, doctor access).

### 6.4 Doctors and contracts

Doctor directory, portal accounts, contracts (type, documented services, dates, status, documents),
expiry reminders, referral statistics (patients, orders, tests, associated revenue, by month/year/branch)
for operational analytics only.

### 6.5 Test catalog

Tests with Arabic/English names, code, category, description, price, internal cost, specimen type,
container, preparation, fasting, turnaround, methodology, units, reference ranges (by sex, age and unit,
including critical limits, each range reviewed and approved by an authorized person), branch
availability and price overrides, in-house/outsourced, active state; packages, panels and profiles;
discounts and promo codes; full price history.

### 6.6 Booking

Patients browse and search (Arabic/English, spelling-tolerant), see prices and preparation, build a
cart, choose branch or home collection, pick an available slot (capacity-based), pay online or choose an
allowed offline method, receive notifications, track, reschedule or cancel within the laboratory's
policy. Staff get a calendar, slot and capacity management, confirmation, walk-in registration,
cancellation handling and no-show reports.

### 6.7 Home collection

Patient: request, tests, address with map pin, date/time, service charge, confirmation, live status,
notifications. Collector app: secure login, assigned tasks, patient contact and address (no results),
navigation, accept, arrival, specimen registration with barcode scanning, timestamps, delivery to lab,
history. Admin: assign/reassign, coverage zones (map polygons), travel fees, working hours, capacity,
live status board.

### 6.8 LIMS workflow

Order registration → barcode labels → collection → reception (validation or rejection with reason and
recollection) → processing → result entry (manual or instrument) → technical review → authorized
approval → PDF report → secure patient notification. Specimens carry unique IDs, types, timestamps,
responsible employees, status and location. Results carry units, reference range snapshot, abnormal and
critical flags, critical-value notification log, revision history. Released results can only be changed
by an amendment that creates a new report version and notifies the patient.

### 6.9 Doctor payments — compliance constraint

The platform **must not** compute, suggest or record commissions, percentages or any payment tied to
the volume or value of referred patients, orders or laboratory revenue. The data model has no fields
for it. Payments to doctors can only be recorded against an active contract for separately documented,
genuine services (e.g. a consulting agreement), with an invoice document and an approver, as fixed
amounts. Referral statistics are read-only analytics.

### 6.10 Finance

Patient invoices, payments (cash, card, wallet, transfer, online), partial payments, refunds with
approval, discounts with permission limits, outstanding balances, expenses with receipts, supplier
payments, cash sessions and daily closing per branch, branch revenue reports, financial audit log.
Money is `DECIMAL(14,2)` end to end; every financial operation runs in a database transaction.

### 6.11 Inventory

Items (reagents, tubes, supplies, PPE, consumables), branch warehouses, batches with expiry, stock
movements (receipt, issue, transfer, adjustment, waste, expiry), purchase orders, suppliers, low-stock
and expiry alerts. Optional consumption rules (e.g. one EDTA tube per CBC specimen).

### 6.12 Employees, roles and permissions

Employees with branch assignments; configurable roles built from a fixed permission catalog; system
role templates (owner, admin, branch manager, receptionist, technician, supervisor, authorized reviewer,
accountant, collector, customer service, inventory manager, doctor); least privilege; MFA mandatory
for owners, admins and anyone who can approve results or move money.

### 6.13 Doctor portal

Login, profile, referrals, electronic lab requests, results of patients who granted access, reports,
referral analytics, contract information.

### 6.14 Notifications and integrations

WhatsApp Business API, SMS, email, push (FCM), Google Maps, payment gateways and analyzer interfaces as
adapters, configured per tenant with encrypted credentials, delivered through queues with retries.
Messages never contain medical values — only secure links that require identity verification.

### 6.15 Reports and analytics

Operational (turnaround times, specimen rejections, workload by section), financial (revenue by branch,
test, payment method; outstanding; expenses), commercial (top tests, new vs returning patients, no-show
rate), doctor referral statistics. Advanced analytics is a plan feature.

### 6.16 Audit logs

Every view, change, approval, release, download and export of patient, result and financial data is
logged with actor, time, IP and before/after where applicable; tamper-evident (hash chain) and
retained per policy.

## 7. Cross-cutting requirements

| Area | Requirement |
| --- | --- |
| Languages | Arabic (RTL) and English (LTR) everywhere, per-user preference; tenant chooses default |
| Currency | EGP default; tenant currency configurable; amounts stored with currency |
| Time | Each tenant/branch has a time zone (default Africa/Cairo, with DST) |
| Accessibility | WCAG 2.1 AA on web; 44 px touch targets; screen-reader labels in both languages |
| Dark mode | All web dashboards and portals |
| Compliance | Egypt Personal Data Protection Law 151/2020 baseline; design for GDPR-style rights (export, erasure with medical-record retention) |
| Data residency | Single region at launch; storage and database region configurable per deployment |

## 8. Release scope by phase

See `12-roadmap.md`. v1.0 = phases 1–6 (web). Mobile apps and analyzer integrations = phase 7.

## 9. Open questions for the product owner

See `00-index.md` → "Decisions needed before implementation".
