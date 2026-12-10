# 06 — Backend Module Structure (NestJS)

## 1. Layout

```
apps/api/src/
├─ main.ts                      bootstrap by mode: API | WORKER | SCHEDULER
├─ app.module.ts
├─ config/                      Zod-validated env, feature defaults
├─ database/
│  ├─ prisma.service.ts         base client (platform-only injection token)
│  ├─ tenant-db.ts              forTenant(tenantId) extension + SET LOCAL app.tenant_id
│  ├─ tenant-models.ts          generated list of tenant-owned models (+ test that it is complete)
│  └─ transactions.ts           tenant transaction helper with retries on serialization failure
├─ common/
│  ├─ context/                  AsyncLocalStorage RequestContext {requestId, tenant, actor, branchIds, ip}
│  ├─ guards/                   TenantResolverGuard, AuthGuard, MfaGuard, EntitlementGuard, PermissionGuard,
│  │                            BranchScopeGuard, CsrfGuard, PlatformOnlyGuard, ImpersonationGuard
│  ├─ decorators/               @Public, @PlatformRoute, @RequirePermissions, @RequireFeature,
│  │                            @RequireLimit, @CurrentActor, @CurrentTenant, @Audit
│  ├─ interceptors/             AuditInterceptor, UsageInterceptor, LoggingInterceptor, ETag/caching
│  ├─ pipes/                    ZodPipe (schemas from packages/contracts)
│  ├─ filters/                  uniform error shape { error: { code, message, details } } + Prisma mapping
│  ├─ pagination/               cursor + offset pagination, filter & sort parsing with allow-lists
│  └─ crypto/                   AES-256-GCM envelope encryption, hashing, HMAC tokens
├─ queues/                      BullMQ registration, per-tenant fair limiter, job context restore
├─ websocket/                   Socket.IO gateway, Redis adapter, room authorisation
└─ modules/
   ├─ auth/                     staff/patient/doctor/platform login, OTP, MFA (TOTP), sessions, refresh rotation
   ├─ tenants/                  registration, approval, lifecycle, profile, branding, settings, retention
   ├─ tenant-domains/           subdomains, custom domains, DNS verification, TLS "ask" endpoint
   ├─ platform-admin/           platform users, platform settings, analytics, impersonation workflow
   ├─ subscriptions/            plans, prices, subscription lifecycle, invoices, payments, billing jobs
   ├─ entitlements/             feature catalog, plan entitlements, overrides, evaluator + cache, usage
   ├─ users/                    tenant users, invitations, password reset, profile, MFA enrolment
   ├─ roles/                    roles, permission catalog, role templates, assignments, branch scope
   ├─ branches/                 branches, hours, closures, capacity
   ├─ employees/                HR profile, branch assignments
   ├─ patients/                 patients, accounts, family links, medical profile, notes, consents, data requests
   ├─ doctors/                  directory, portal accounts, referral statistics, patient access
   ├─ doctor-contracts/         contracts, documents, documented service payments (no referral-based pay)
   ├─ catalog/                  categories, specimen/container types, tests, ranges (+review), packages, discounts, price history
   ├─ appointments/             availability, booking, cart pricing, reschedule/cancel policy, walk-ins, no-shows
   ├─ home-collection/          coverage zones, collectors, assignment, tracking, collector app endpoints
   ├─ orders/                   order registration, items, cancellation, order status machine
   ├─ specimens/                barcodes, labels (ZPL/PDF), collection, reception, rejection, recollection, storage
   ├─ laboratory/               worklists per section/instrument, processing states
   ├─ results/                  entry, calculated tests, flags, critical alerts, review, approval, amendments
   ├─ reports/                  PDF rendering, versions, verification codes, secure access links
   ├─ instruments/              analyzer gateway API, mappings, result import (ASTM/HL7/CSV parsers)
   ├─ finance/                  invoices, payments, refunds, cash sessions & daily closing, expenses, balances
   ├─ inventory/                items, warehouses, batches, movements, purchase orders, suppliers, alerts
   ├─ notifications/            templates, dispatcher, in-app inbox, push devices, delivery webhooks
   ├─ integrations/             per-tenant credentials (encrypted), connection tests, adapter registry
   ├─ analytics/                operational, financial, commercial, referral analytics; platform analytics
   ├─ audit-logs/               writer (hash chain), query API, exports
   ├─ files/                    upload validation, encrypted storage, signed downloads
   └─ public/                   unauthenticated tenant-public endpoints: branding, catalog, availability
```

## 2. Module anatomy

Every domain module follows the same shape:

```
modules/results/
├─ results.module.ts
├─ results.controller.ts          HTTP only: parse (ZodPipe), authorise (decorators), delegate
├─ results.service.ts             use cases, transactions, domain events
├─ results.repository.ts          all Prisma access via TenantDb (no raw Prisma elsewhere)
├─ results.policy.ts              fine-grained rules (e.g. approver ≠ entering user when required)
├─ results.events.ts              domain events → queues / websocket
└─ __tests__/                     unit (service/policy) + API (Supertest) + cross-tenant cases
```

Rules enforced by lint (`eslint-plugin-boundaries`): controllers do not import Prisma; only repositories use
`TenantDb`; only `platform-admin`, `subscriptions`, `entitlements`, `tenants` and `analytics(platform)` may
inject the unscoped `PlatformDb`.

## 3. Guard order (tenant routes)

```
TenantResolverGuard → AuthGuard → (ImpersonationGuard) → MfaGuard → EntitlementGuard
→ PermissionGuard → BranchScopeGuard → CsrfGuard (cookie auth, unsafe methods) → ZodPipe
```

## 4. Adapters (ports & adapters)

| Port | Adapters (dev driver first) |
| --- | --- |
| `MessageChannel` | `LogChannel`, `MetaWhatsApp`, `GenericHttpSms`, `VictoryLinkSms`, `SmtpEmail`, `SesEmail`, `FcmPush` |
| `PaymentGateway` | `FakeGateway`, `Paymob`, `Fawry`, `Stripe` (platform billing) |
| `GeoService` | `FakeGeo` (point-in-polygon locally), `GoogleMaps` (geocoding, distance matrix) |
| `ObjectStorage` | `S3Storage` (S3/R2/MinIO) |
| `PdfRenderer` | `ChromiumPdf` (worker) |
| `ResultImporter` | `AstmParser`, `Hl7v2Parser`, `CsvParser` |
| `DnsVerifier` | `FakeDns`, `NodeDns` |

Credentials are loaded per tenant from `TenantIntegration` (decrypted in memory, cached briefly), falling back
to platform defaults only where the plan allows "use platform SMS/WhatsApp".

## 5. Real-time events (Socket.IO)

| Event | Room | Audience |
| --- | --- | --- |
| `specimen.updated` | `tenant:{t}:branch:{b}` | Reception, lab staff |
| `result.critical` | `tenant:{t}:perm:results.review` | Supervisors (until acknowledged) |
| `homeVisit.location` | `tenant:{t}:homeVisit:{id}` | Patient tracking that visit, dispatchers |
| `homeVisit.assigned` | `user:{collectorId}` | Collector app |
| `notification.new` | `user:{id}` | In-app inbox |

Room membership is decided by the server after authentication; clients cannot join rooms by name.
