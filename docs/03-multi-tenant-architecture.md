# 03 — Multi-Tenant Architecture

## 1. Strategy

**Shared PostgreSQL database, shared schema, `tenant_id` on every tenant-owned row**, enforced in six
independent layers so that a bug in any single layer cannot leak data between laboratories.

Why not schema-per-tenant or database-per-tenant at launch: hundreds to thousands of tenants make
per-tenant migrations, connection pools and backups expensive and slow; shared schema with defence in
depth gives equivalent isolation for this workload. A dedicated-database option for very large or
regulated tenants is kept open (`Tenant.dataLocation`), not built.

```mermaid
flowchart TB
  subgraph Hosts
    H1[lab1.labflow.app]
    H2[lab2.labflow.app]
    H3[results.cairolab.com<br/>custom domain]
    HP[console.labflow.app<br/>platform]
  end
  H1 & H2 & H3 & HP --> TR

  subgraph API["API request pipeline"]
    TR["① Tenant resolution<br/>host → tenant (TenantDomain, cached)"]
    AU["② Authentication<br/>token.tenantId must equal resolved tenant"]
    EN["③ Entitlements<br/>plan + overrides allow feature/limit"]
    PE["④ Permissions<br/>RBAC in tenant, branch scope"]
    TX["⑤ Tenant-scoped data access<br/>Prisma extension injects tenantId,<br/>SET LOCAL app.tenant_id"]
  end
  TR --> AU --> EN --> PE --> TX

  subgraph DB["PostgreSQL"]
    FK["⑥a Composite foreign keys<br/>(tenant_id, x_id) → (tenant_id, id)<br/>cross-tenant relations impossible"]
    RLS["⑥b Row Level Security<br/>tenant_id = current_setting('app.tenant_id')"]
  end
  TX --> FK --> RLS

  subgraph Platform["Platform data (no tenant_id)"]
    PD[Plans · Features · Platform users ·<br/>Platform settings · Permission catalog]
  end
  subgraph TenantData["Tenant data (tenant_id NOT NULL)"]
    TD[Patients · Orders · Specimens · Results ·<br/>Invoices · Inventory · Users · Settings …]
  end
```

## 2. Layer ① — Tenant resolution

| Request | How the tenant is resolved |
| --- | --- |
| Browser on `{slug}.labflow.app` or a verified custom domain | `Host` header → `TenantDomain.hostname` (only `VERIFIED` domains) → tenant. Cached in Redis for 60 s, invalidated on domain change. |
| Platform console `console.labflow.app` | Resolves to **no tenant**; only platform routes are mounted for that host. |
| Mobile apps | Patient app: tenant chosen once (lab code / QR / link), stored as `X-Tenant: slug`; collector app: from the staff login. Header is only a *hint*: the server verifies it against the session's tenant. |
| Analyzer gateway / API keys | Tenant comes from the API key record, never from the request body. |
| Webhooks (WhatsApp, payments) | Tenant comes from the signed webhook route (`/webhooks/{provider}/{integrationId}`) and the integration record, after signature verification. |
| Background jobs | `tenantId` in the job payload, set by the producer from its own tenant context. |

Rules:

- **`tenantId` from a client body or query is ignored.** DTO schemas for tenant routes do not even accept it.
- Unknown host → 404 page with no tenant information. Suspended tenant → "service unavailable" page; API returns `423 TENANT_SUSPENDED` (platform-level reads allowed for billing).
- The resolved tenant is stored in an `AsyncLocalStorage` request context (`TenantContext`) available to every service, repository and logger.

## 3. Layer ② — Authentication bound to tenant

- Every session (`AuthSession`) stores `tenantId` (null only for platform users).
- Access tokens carry `tid` (tenant), `sub`, `typ` (platform | staff | patient | doctor | collector), `sid`.
- Guard rejects with `401` if `token.tid !== resolvedTenant.id`. A staff token from lab1 is useless on lab2 even if the user exists in both.
- Same email/phone may exist in several tenants as **separate identities** (`@@unique([tenantId, email])`). There is no global login across labs.
- Platform users authenticate only on the platform host; their tokens are rejected on tenant hosts except through an impersonation session (§8).

## 4. Layer ③ — Entitlements

Before a tenant feature runs, `EntitlementGuard` checks the tenant's effective entitlements (plan +
overrides, cached) — e.g. `module.inventory`, `limit.branches`. Details in `10-subscriptions-entitlements.md`.

## 5. Layer ④ — Permissions (RBAC)

Permissions are checked per tenant user (`@RequirePermissions('results.approve')`), optionally scoped to
branches. Branch scope is applied as an extra filter (`branchId IN user.branchIds`) for branch-scoped roles.
See `09-roles-matrix.md`.

## 6. Layer ⑤ — Tenant-scoped data access

### 6.1 Prisma client extension

```ts
// Simplified: every request/job uses `db = prisma.forTenant(tenantId)`
export const forTenant = (tenantId: string) =>
  prisma.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) return query(args);
          // reads/updates/deletes: AND tenantId
          if ('where' in args) args.where = { ...args.where, tenantId };
          // creates: force tenantId (client-supplied value is overwritten)
          if (operation === 'create') args.data = { ...args.data, tenantId };
          if (operation === 'createMany') args.data = [args.data].flat().map((d) => ({ ...d, tenantId }));
          if (operation === 'upsert') { args.create = { ...args.create, tenantId }; }
          return query(args);
        },
      },
    },
  });
```

- `TENANT_MODELS` is generated from the schema (every model with a `tenantId` field) and a unit test fails
  if a tenant-owned model is missing from it.
- Raw SQL is only allowed through a helper that requires a `tenantId` parameter; a lint rule forbids
  `$queryRawUnsafe` and direct `prisma.` usage outside the database module.
- The unscoped client is only injectable into platform modules (`PlatformDb`), enforced by module boundaries.

### 6.2 Transaction context for RLS

Each request/job runs inside a transaction that first executes
`SELECT set_config('app.tenant_id', $1, true)` (transaction-local). Interactive transactions are used for
writes; reads use a short transaction as well so RLS always has a tenant.

## 7. Layer ⑥ — Database guarantees

### 7.1 Composite foreign keys (cross-tenant relations are impossible)

Every tenant table has `@@unique([tenantId, id])`. Every relation between tenant tables uses both columns:

```prisma
model Order {
  tenantId  String @db.Uuid
  patientId String @db.Uuid
  patient   Patient @relation(fields: [tenantId, patientId], references: [tenantId, id])
  @@unique([tenantId, id])
}
```

PostgreSQL therefore refuses to link lab2's order to lab1's patient, even if application code is wrong.
The cross-tenant test suite includes direct SQL attempts that must fail with a foreign-key violation.

### 7.2 Row Level Security

Applied by a migration to every tenant table:

```sql
ALTER TABLE "Patient" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Patient" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON "Patient"
  USING      ("tenantId" = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::uuid);
```

- The application connects as `labflow_app` (not the table owner, no `BYPASSRLS`).
- Platform jobs that legitimately read across tenants (billing, analytics, retention) connect as
  `labflow_platform` with explicit, audited queries, and only from platform modules.
- If `app.tenant_id` is not set, `current_setting(..., true)` returns NULL and **no rows** are visible —
  fail closed.

## 8. Platform data vs tenant data

| Platform (no `tenantId`) | Tenant-owned (`tenantId NOT NULL`) | Platform-about-tenant (`tenantId` FK, platform-managed) |
| --- | --- | --- |
| PlatformUser, PlatformSetting, SubscriptionPlan, PlanPrice, Feature, PlanEntitlement, Permission catalog, LegalDocument (platform), PlatformAuditLog | Everything a laboratory operates: users, roles, patients, doctors, branches, catalog, orders, specimens, results, reports, finance, inventory, notifications, integrations, settings, audit log | Tenant, TenantDomain, TenantBranding, Subscription, SubscriptionInvoice, SubscriptionPayment, TenantEntitlementOverride, UsageCounter, ImpersonationSession |

Tenants can **read** their own subscription/invoices/usage through dedicated endpoints; they can never
write platform-managed rows.

## 9. Support impersonation

1. Platform support opens a request with reason and ticket reference.
2. Tenant setting `allowSupportAccess` must be on (owner controls it); otherwise owner approval is required.
3. A time-boxed `ImpersonationSession` (default 30 min, read-only by default) issues a special token with
   `typ=staff`, `imp=<platformUserId>`, limited permissions.
4. A banner is shown in the UI; every action is audited with both identities; the tenant owner sees the
   session in their audit log and gets a notification.
5. Results approval, payments, exports and permission changes are always blocked in impersonation.

## 10. Other shared infrastructure, tenant-aware

| Resource | Isolation |
| --- | --- |
| Redis cache keys | `t:{tenantId}:…` prefix; rate-limit keys include tenant |
| BullMQ jobs | `tenantId` in payload; worker re-establishes tenant context; per-tenant fair-share limiter so one lab cannot starve others |
| Object storage | Keys `tenants/{tenantId}/{purpose}/…`; per-tenant data encryption key (envelope encryption with a platform master key); signed access only through the API |
| Socket.IO | Server joins sockets to `tenant:{id}`, `tenant:{id}:branch:{b}`, `user:{id}` after auth; clients cannot choose rooms |
| Search | PostgreSQL full-text + trigram, always filtered by tenant |
| Logs/metrics | `tenantId` attached; no PHI in logs |
| Sequences (patient no., order no., invoice no.) | `TenantSequence` per tenant and scope — numbering is independent per lab |

## 11. Custom domains

1. Tenant (plan feature `custom_domain`) adds `results.cairolab.com`.
2. API creates `TenantDomain(status=PENDING_VERIFICATION, verificationToken)`; tenant adds a TXT record
   `_labflow.results.cairolab.com = token` and a CNAME to `edge.labflow.app`.
3. Verification job checks DNS; on success → `VERIFIED`.
4. Caddy on-demand TLS calls `GET /internal/tls/ask?domain=…`; the API answers 200 only for verified domains
   of active tenants — no certificates for arbitrary hosts.
5. Cookies are host-only, so sessions on the subdomain and the custom domain are separate (by design).

## 12. Automated cross-tenant security tests

A dedicated suite (`test/security/cross-tenant.*.test.ts`) seeds two tenants with identical-looking data
and, for **every** tenant route in the OpenAPI document, attempts:

1. lab1 token on lab2 host → 401.
2. lab1 token on lab1 host with lab2 resource IDs (path, query, body) → 404, never 200/403 with data.
3. Body containing `tenantId` of lab2 → ignored; created rows belong to lab1.
4. List endpoints never return lab2 rows (checked by unique markers).
5. Direct SQL as `labflow_app` with `app.tenant_id` = lab1 selecting lab2 rows → 0 rows; inserting a lab1
   order pointing at a lab2 patient → foreign-key violation.
6. Socket subscriptions to another tenant's rooms → refused.
7. Storage: lab1 cannot fetch a lab2 file through any API route.
8. Jobs: a job forged with lab2 `tenantId` but lab1 entity IDs → no effect.

The route list is generated from the OpenAPI spec, so a new endpoint without a cross-tenant test fails CI.
