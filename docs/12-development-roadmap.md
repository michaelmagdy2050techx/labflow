# 12 — Development Roadmap

Each phase ends with: migrations, validation, automated tests (unit, API, cross-tenant, E2E where relevant)
passing in CI, documentation updated, and an accurate completion report (what works, what was not tested,
what needs credentials). Nothing is marked done with fake buttons or untested integrations.

| Phase | Scope | Main deliverables | Exit criteria |
| --- | --- | --- | --- |
| **1. Requirements & design** (this set) | PRD, architecture, tenancy, ERD, schema, modules, sitemap, API, roles, entitlements, security, roadmap | `docs/01–12`, validated `prisma/schema.prisma` | Approved by product owner |
| **2. SaaS foundation** | Monorepo, CI, Docker dev stack; tenant resolution; `TenantDb` + RLS migrations; auth for all actor types with MFA and refresh rotation; platform console (tenants, registrations, approval, suspension, domains); plans, prices, features, entitlements, overrides; subscription lifecycle & billing jobs (fake gateway); tenant settings & branding; usage counters | Running platform console + lab admin shell on subdomains; registration → approval → trial | Cross-tenant suite green for all routes; entitlement & lifecycle tests; E2E: register lab → approve → owner logs in on subdomain |
| **3. Laboratory management** | Branches, hours, closures; employees, invitations, roles & permissions UI; patients, accounts, family, medical profile, notes, consents; doctors & contracts (documented services only); test catalog, ranges with review/approval, packages, discounts, price history, CSV import | Lab can be fully configured and staffed | Permission matrix tests per role; range approval & SoD tests; E2E: admin configures catalog and staff |
| **4. LIMS** | Orders; specimen generation, barcodes & labels (PDF/ZPL); collection, reception, rejection, recollection, storage; worklists; result entry, flags, critical alerts (real time); technical review; authorized approval; versions & amendments; PDF reports with QR verification; secure links + OTP | Walk-in patient → result released end to end | E2E: order → labels → receive → enter → review → approve → patient opens link with OTP; audit assertions; PDF snapshot tests |
| **5. Booking & home collection** | Public lab site (tenant-branded), catalog SEO, availability engine (branch/zone/collector capacity), cart & quote, OTP booking, online payment (adapter, fake + one real gateway in sandbox), reschedule/cancel policy; coverage zones (map), collectors, dispatch board, tracking; patient portal (results, trends, family, payments, privacy) | Patients self-serve | E2E mobile viewport: booking < 60 s; home visit lifecycle; capacity race tests |
| **6. Finance, inventory, analytics** | Invoices, payments, refunds, discounts, cash sessions & daily closing, expenses, supplier payments; inventory items, warehouses, batches, movements, POs, alerts, tube consumption on collection; operational/financial/commercial/referral analytics; platform analytics (MRR, ARR, churn) | Lab runs its finances and stock in LabFlow | Decimal/transaction tests; reconciliation tests; analytics fixtures |
| **7. Mobile & integrations** | Expo patient app (white-label at runtime) and collector app (barcode scanning, maps, offline queue); FCM push; WhatsApp Cloud API, SMS, email adapters with tenant credentials; Google Maps; analyzer gateway (ASTM/HL7/CSV) | Apps on internal testing tracks | Device tests on Android/iOS simulators; adapter contract tests; real-credential smoke tests documented separately (only claimed when actually run) |
| **8. Hardening & launch** | Load tests, query optimisation & partitioning, security testing (ZAP, pen-test fixes), backup/restore drill, observability dashboards, runbooks, production deployment, user & admin documentation (ar/en) | Commercial release candidate | SLOs met under load; zero open high/critical findings; restore drill passed |

## Increment plan inside a phase

Work is delivered as vertical slices (API + UI + tests) behind feature flags, each committed with tests green:

1. Contract (Zod) → 2. migration → 3. repository/service with unit tests → 4. controller + API tests incl.
cross-tenant cases → 5. UI with RTL/LTR + empty/loading/error states → 6. E2E for the journey → 7. docs.

## Dependencies on the product owner

| Needed by | Item |
| --- | --- |
| Phase 2 | Final product name and platform domain; hosting region/provider; payment gateway for subscription billing |
| Phase 5 | Patient payment gateways to support first (Paymob / Fawry / other) and sandbox accounts |
| Phase 7 | Apple/Google developer accounts; Firebase project; WhatsApp Business account for testing; one analyzer model + protocol sample for the first instrument integration |
| Phase 8 | Legal review of platform terms, DPA, and default patient privacy policy |
