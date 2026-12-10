# 09 — User Roles Matrix

Roles are **data**: each tenant gets system role templates on creation and can clone/edit them or create
custom roles from the permission catalog. Platform roles are separate and never mix with tenant roles.

Legend: ✅ full · 👁 read · 🅑 limited to the user's branches · 🔒 requires recent MFA · — none.
**MFA is mandatory** for Owner, Lab Admin, Branch Manager, Supervisor, Authorized Reviewer, Accountant and
Inventory Manager accounts; optional (encouraged) for others.

## 1. Platform roles (console host)

| Capability | Super Admin | Support | Billing | Read-only |
| --- | --- | --- | --- | --- |
| View analytics, tenants, usage | ✅ | ✅ | ✅ | 👁 |
| Approve/reject registrations, create tenants | ✅ | — | — | — |
| Suspend/reactivate, schedule deletion | ✅🔒 | — | — | — |
| Domains | ✅ | ✅ | — | 👁 |
| Plans, prices, features, entitlements, overrides | ✅🔒 | — | 👁 | 👁 |
| Subscriptions: change plan, extend trial/grace | ✅ | — | ✅ | 👁 |
| Invoices & manual payments | ✅ | — | ✅🔒 | 👁 |
| Support impersonation (audited, time-boxed) | ✅ | ✅ | — | — |
| Platform settings & integrations | ✅🔒 | — | — | — |
| Platform users | ✅🔒 | — | — | — |
| Tenant patient/result/financial data | — (only via impersonation, read-only by default) | — | — | — |

## 2. Tenant role templates — modules

| Module | Owner | Lab Admin | Branch Mgr | Reception | Technician | Supervisor | Auth. Reviewer | Accountant | Collector | Cust. Service | Inventory Mgr | Doctor |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Dashboard | ✅ | ✅ | 🅑 | 🅑 (ops widgets) | 🅑 (lab widgets) | 🅑 | 🅑 | 🅑 (finance) | — | 🅑 | 🅑 (stock) | — |
| Patients (demographics) | ✅ | ✅ | 🅑 | ✅ | 👁 (name, age, sex, order) | 👁 | 👁 | 👁 (billing) | 👁 (assigned visits only) | ✅ | — | 👁 (consented) |
| Patient medical profile | ✅ | ✅ | 🅑 | 👁 | 👁 | 👁 | ✅ | — | — | — | — | 👁 (consented) |
| Patient internal notes | ✅ | ✅ | 🅑 | ✅ | — | 👁 | 👁 | — | — | ✅ | — | — |
| Doctors directory | ✅ | ✅ | 👁 | 👁 | — | 👁 | 👁 | 👁 | — | 👁 | — | self |
| Doctor contracts & service payments | ✅🔒 | ✅🔒 | — | — | — | — | — | 👁 | — | — | — | 👁 own |
| Referral statistics | ✅ | ✅ | 🅑 | — | — | — | — | 👁 | — | — | — | own |
| Catalog (view) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | 👁 | ✅ | 👁 | 👁 |
| Catalog edit / pricing | ✅ | ✅ | — | — | — | — | — | 👁 | — | — | — | — |
| Reference ranges: edit draft | ✅ | ✅ | — | — | — | ✅ | ✅ | — | — | — | — | — |
| Reference ranges: approve | — | — | — | — | — | — | ✅🔒 | — | — | — | — | — |
| Appointments & walk-ins | ✅ | ✅ | 🅑 | 🅑 | — | 👁 | — | 👁 | — | 🅑 | — | create requests |
| Slot/capacity configuration | ✅ | ✅ | 🅑 | — | — | — | — | — | — | — | — | — |
| Home collection dispatch | ✅ | ✅ | 🅑 | 🅑 | — | — | — | — | own tasks | 🅑 | — | — |
| Orders | ✅ | ✅ | 🅑 | 🅑 | 👁 | 🅑 | 👁 | 👁 | 👁 (assigned) | 🅑 | — | own requests |
| Specimens: label/collect/receive | ✅ | ✅ | 🅑 | 🅑 | 🅑 | 🅑 | — | — | collect only | — | — | — |
| Specimens: reject / recollection | ✅ | ✅ | — | — | 🅑 | 🅑 | 🅑 | — | — | — | — | — |
| Result entry | — | — | — | — | 🅑 | 🅑 | 🅑 | — | — | — | — | — |
| Technical review | — | — | — | — | — | 🅑 | 🅑 | — | — | — | — | — |
| Authorized approval & release | — | — | — | — | — | — | 🅑🔒 | — | — | — | — | — |
| Result amendment | — | — | — | — | — | — | 🅑🔒 | — | — | — | — | — |
| Reports: view/download/resend | ✅ | ✅ | 🅑 | 🅑 (resend only, no values in UI list) | 🅑 | 🅑 | 🅑 | — | — | 🅑 (resend) | — | 👁 consented |
| Invoices & payments | ✅ | ✅ | 🅑 | 🅑 | — | — | — | ✅ | collect cash on visit (record only) | 🅑 | — | — |
| Discounts above default limit | ✅ | ✅ | 🅑 (limit) | — | — | — | — | ✅ | — | — | — | — |
| Refund request / approve | ✅ / ✅🔒 | ✅ / ✅🔒 | 🅑 / — | 🅑 / — | — | — | — | ✅ / ✅🔒 | — | — | — | — |
| Cash sessions & daily closing | ✅ | ✅ | 🅑 | 🅑 (own session) | — | — | — | ✅ | — | — | — | — |
| Expenses | ✅ | ✅ | 🅑 submit | — | — | — | — | ✅ approve🔒 | — | — | 🅑 submit | — |
| Inventory | ✅ | ✅ | 🅑 👁 | — | 🅑 issue | 🅑 | — | 👁 | — | — | ✅ | — |
| Purchase orders & suppliers | ✅ | ✅ | — | — | — | — | — | 👁 + supplier payments | — | — | ✅ (approve by Owner/Admin) | — |
| Analytics & reports | ✅ | ✅ | 🅑 | — | — | 🅑 (operational) | 🅑 (operational) | ✅ (financial) | — | — | 🅑 (stock) | own |
| Branches | ✅ | ✅ | 🅑 edit | — | — | — | — | — | — | — | — | — |
| Employees & roles | ✅🔒 | ✅🔒 | 🅑 assign existing roles | — | — | — | — | — | — | — | — | — |
| Integrations & API keys | ✅🔒 | ✅🔒 | — | — | — | — | — | — | — | — | — | — |
| Branding, domains, settings | ✅ | ✅ | — | — | — | — | — | — | — | — | — | — |
| Subscription & billing | ✅🔒 | 👁 | — | — | — | — | — | 👁 | — | — | — | — |
| Support access setting | ✅🔒 | — | — | — | — | — | — | — | — | — | — | — |
| Audit log | ✅ | ✅ | 🅑 | — | — | 🅑 (lab) | 🅑 (lab) | 🅑 (finance) | — | — | — | — |
| Privacy requests (export/erasure) | ✅🔒 | ✅🔒 | — | — | — | — | — | — | — | — | — | — |

## 3. Separation-of-duties rules (configurable per tenant, defaults shown)

| Rule | Default |
| --- | --- |
| A result cannot be technically reviewed by the same user who entered it | ON |
| A result cannot be authorized by the same user who entered it | ON (can be relaxed for single-person labs, logged) |
| Refund cannot be approved by the requester | ON |
| Expense cannot be approved by its creator | ON |
| Reference range cannot be approved by its author | ON |
| Purchase order cannot be approved by its creator | ON |

## 4. Patients and doctors (external identities)

| Actor | Can access |
| --- | --- |
| Patient account | Own profile and family members linked to the account; their appointments, invoices, **released** results and reports; consents |
| Doctor | Own profile/contracts/statistics; patients with an active `DOCTOR_ACCESS` consent (released results only, every view audited); requests they created |

## 5. Permission catalog (excerpt)

`dashboard.view` · `patients.read|create|update|merge|medical|notes.read|notes.write|consents` ·
`privacy.manage` · `doctors.read|manage|stats|contracts.read|contracts.manage` · `catalog.read|update|pricing|discounts|ranges.edit|ranges.approve` ·
`appointments.view|create|manage|configure` · `homevisits.dispatch|configure` · `orders.read|create|update|cancel` ·
`specimens.read|labels|collect|receive|reject|store` · `lab.process|instruments` ·
`results.read|enter|review|approve|amend` · `reports.read|manage` · `finance.view|invoices.read|invoices.manage|payments.create|refunds.request|refunds.approve|cash|expenses.submit|expenses.approve|suppliers` ·
`inventory.view|manage|move|purchase|suppliers` · `analytics.view|export` · `branches.read|manage` ·
`employees.read|manage` · `roles.manage` · `notifications.view|manage` · `integrations.manage` ·
`settings.manage|branding|domains` · `billing.manage` · `audit.view|export`

Permissions marked sensitive in the catalog (`results.approve`, `results.amend`, `catalog.ranges.approve`,
`finance.refunds.approve`, `finance.expenses.approve`, `roles.manage`, `integrations.manage`, `privacy.manage`,
`billing.manage`) require an MFA-verified session within the last 12 hours.
