# 02 — System Architecture

## 1. Overview

```mermaid
flowchart LR
  subgraph Clients
    W[Next.js web app<br/>platform console · lab admin ·<br/>patient portal · doctor portal]
    PA[Patient app<br/>Expo / React Native]
    CA[Collector app<br/>Expo / React Native]
    INS[Analyzer gateway<br/>on-site agent]
  end

  subgraph Edge
    RP[Reverse proxy<br/>Caddy · automatic TLS incl.<br/>on-demand certs for custom domains]
  end

  subgraph Core["Application (stateless, horizontally scalable)"]
    API[NestJS API<br/>REST /api/v1 · Swagger]
    WS[Socket.IO gateway<br/>tenant rooms]
    WK[Workers<br/>BullMQ consumers]
    SCH[Scheduler<br/>repeatable jobs]
  end

  subgraph Data
    PG[(PostgreSQL 17<br/>shared schema · tenant_id · RLS)]
    RD[(Redis 7<br/>queues · cache · rate limits ·<br/>socket adapter)]
    S3[(S3-compatible storage<br/>private · AES-256-GCM per file)]
  end

  subgraph External["Adapters (per-tenant credentials, encrypted)"]
    WA[WhatsApp Cloud API]
    SMS[SMS providers]
    EM[Email SMTP/API]
    FCM[Firebase push]
    MAP[Google Maps]
    PAY[Payment gateways<br/>Paymob · Fawry · …]
  end

  W & PA & CA --> RP --> API
  RP --> WS
  INS -->|HTTPS + API key| API
  API --> PG & RD & S3
  WS --> RD
  WK --> PG & RD & S3
  WK --> WA & SMS & EM & FCM & PAY
  API --> MAP
  SCH --> RD
```

### Key properties

- **One codebase, one deployment, many tenants.** Tenants are isolated by data, not by infrastructure.
- **Stateless API and workers.** Any number of replicas; sessions live in PostgreSQL, rate limits and
  queues in Redis, Socket.IO uses the Redis adapter.
- **Everything external is an adapter** behind an interface with a development driver (log/fake), so
  the system runs locally with no third-party accounts and a tenant can switch providers.

## 2. Monorepo layout (pnpm + Turborepo)

```
labflow/
├─ apps/
│  ├─ api/                 NestJS 12 — REST, WebSocket gateway, workers (same image, different entrypoints)
│  ├─ web/                 Next.js 16 App Router — all four web surfaces, host-based tenant resolution
│  ├─ patient-app/         Expo (React Native) — phase 7
│  └─ collector-app/       Expo (React Native) — phase 7
├─ packages/
│  ├─ contracts/           Zod schemas + inferred types + API route constants (shared by web, mobile, api)
│  ├─ domain/              Pure business logic: money (decimal.js), reference ranges, flags, Arabic search,
│  │                       time zones, slot computation, entitlement evaluation
│  ├─ ui/                  shadcn/ui components themed via CSS variables (tenant theme), RTL/LTR, dark mode
│  ├─ api-client/          Typed fetch client used by web and mobile (TanStack Query hooks)
│  └─ config/              eslint, tsconfig, tailwind preset
├─ prisma/                 schema.prisma, migrations, RLS SQL, seed (platform defaults + demo tenant)
├─ deploy/                 Dockerfiles, compose (dev/prod), Caddy, backup jobs
├─ e2e/                    Playwright
└─ docs/
```

The API, workers and scheduler are one NestJS application started in different modes
(`API`, `WORKER`, `SCHEDULER`), so business logic is never duplicated.

## 3. Technology choices

| Concern | Choice | Notes |
| --- | --- | --- |
| Language | TypeScript (strict) everywhere | |
| API | NestJS 12, REST, `/api/v1`, OpenAPI generated from Zod contracts | |
| Validation | Zod schemas in `packages/contracts` | Same schema validates web forms (React Hook Form), mobile forms and API input |
| ORM | Prisma 7 (driver adapter `pg`) | Composite tenant foreign keys, migrations, seed |
| Database | PostgreSQL 17 | Shared schema with `tenant_id`, Row Level Security as a second layer |
| Cache/queues | Redis 7 + BullMQ | Notifications, PDF generation, imports, billing runs, alerts, usage counters |
| Real time | Socket.IO (Redis adapter) | Rooms per tenant/branch/user; specimen board, home-visit tracking, critical alerts |
| Auth | Short-lived JWT (access) + rotating opaque refresh tokens, httpOnly cookies on web, secure storage on mobile | MFA (TOTP) for sensitive roles |
| Web | Next.js 16 App Router, React 19, Tailwind 4, shadcn/ui, TanStack Query, React Hook Form, Zustand (UI state only) | next-intl for ar/en |
| Mobile | Expo SDK, React Native, Expo Router, TanStack Query, expo-secure-store, expo-camera (barcodes), react-native-maps | Phase 7 |
| PDF | Server-side HTML → PDF (Playwright/Chromium in a worker) with tenant templates | Deterministic, bilingual, QR verification code |
| Barcodes | Code 128 labels (bwip-js), ZPL output for label printers, QR on reports | |
| Money | `DECIMAL(14,2)` in DB, `decimal.js` in code, never JS floats | |
| Storage | S3-compatible (AWS S3, Cloudflare R2, MinIO) | Per-file AES-256-GCM, tenant-prefixed keys |
| Observability | pino JSON logs (request id, tenant id, no PHI), OpenTelemetry traces, Sentry-compatible error tracking, Prometheus metrics | Loki/Grafana or a hosted equivalent |
| Reverse proxy | Caddy | Automatic TLS; on-demand TLS for verified custom domains (asks the API whether a host is allowed) |
| CI/CD | GitHub Actions → container registry → deploy | Lint, typecheck, unit, API, cross-tenant suite, E2E, image scan |

## 4. Request lifecycle

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (lab2.labflow.app)
  participant C as Caddy
  participant A as API
  participant R as Redis
  participant P as PostgreSQL

  B->>C: GET /api/v1/patients (cookie)
  C->>A: forwarded (Host: lab2.labflow.app)
  A->>A: TenantResolver: host → tenant (Redis cache, 60 s)
  A->>A: AuthGuard: verify JWT · token.tenantId == resolved tenant
  A->>A: EntitlementGuard: feature "patients" enabled for plan
  A->>A: PermissionGuard: user has "patients.read"
  A->>P: BEGIN · SET LOCAL app.tenant_id = 'lab2-uuid'
  A->>P: SELECT … WHERE tenant_id = 'lab2-uuid' (Prisma extension adds it)
  Note over P: RLS policy also enforces tenant_id = current_setting('app.tenant_id')
  P-->>A: rows
  A->>P: COMMIT
  A->>R: usage counter (API calls)
  A-->>B: 200 JSON
```

## 5. Asynchronous work

| Queue | Producers | Consumers do |
| --- | --- | --- |
| `notifications` | Bookings, results, home visits, billing | Render tenant template, send via tenant's adapter, retry with backoff, fall back channel, record status |
| `reports` | Result release, amendment | Render PDF, encrypt and store, create report version, trigger patient notification |
| `critical-alerts` | Result entry with critical flag | Real-time alert to supervisors; escalation if not acknowledged |
| `billing` | Scheduler (daily) | Renew subscriptions, issue invoices, trial expiry, grace → suspension, reminders |
| `usage` | API, uploads | Aggregate usage counters (orders, storage, API calls) |
| `imports` | Admin uploads, analyzer gateway | Catalog import, result import from instruments (ASTM/HL7/CSV) |
| `inventory-alerts` | Scheduler, stock movements | Low stock and expiry alerts |
| `retention` | Scheduler | Tenant deletion after retention, expired links/sessions/OTP cleanup |

Every job carries `tenantId`; workers open a tenant-scoped transaction exactly like requests do.

## 6. Reuse from the earlier single-lab build (`elra3y`)

These parts were built and tested there and will be ported with tenant scoping added, not rewritten:

| Component | Change needed |
| --- | --- |
| OTP service (hashing, attempts, rate limits) | Scope by tenant; OTP target = tenant + phone |
| Sessions with refresh rotation and reuse detection | Add `tenantId` and subject types (platform, staff, patient, doctor) |
| CSRF double-submit guard, Redis rate limiter, error filter, Zod pipe | As is |
| BullMQ messaging with retries and SMS fallback, Meta WhatsApp driver, signed webhook | Per-tenant credentials and templates |
| Encrypted file storage (AES-256-GCM, AAD = key) | Tenant-prefixed keys; per-tenant data keys (envelope encryption) |
| Availability engine with atomic capacity reservation | Generalised to branch, zone and collector capacity |
| Reference range selection, flags, trend series per unit | Adds critical limits and review status |
| Arabic search normalisation, Cairo DST-safe time helpers | As is |

## 7. Environments

| Environment | Purpose | Notes |
| --- | --- | --- |
| Local | Development | `docker compose` (Postgres, Redis, MinIO, Mailpit), fake adapters, seeded platform + 2 demo tenants |
| CI | Every push | Ephemeral Postgres/Redis/MinIO, full test pyramid incl. cross-tenant suite |
| Staging | Pre-release | Production-like, synthetic data only |
| Production | Customers | Managed Postgres with PITR, Redis with persistence, object storage with versioning, multi-replica API/workers |

## 8. Scalability path

- Start: single Postgres primary + read replica for analytics; API and workers scaled horizontally.
- Hot tables (`audit_logs`, `notifications`, `specimen_events`, `usage_counters`) partitioned by month.
- Large tenants can be moved to a dedicated database later: every query already carries `tenant_id`,
  and a tenant → database routing table is reserved in the design (`Tenant.dataLocation`).
