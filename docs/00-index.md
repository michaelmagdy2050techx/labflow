# LabFlow — Design Documents

LabFlow is a generic multi-tenant SaaS platform for medical laboratories (temporary name). No laboratory name,
branding, prices or reference ranges are hardcoded; all of it is tenant data.

| # | Document |
| --- | --- |
| 01 | [Product Requirements](01-product-requirements.md) |
| 02 | [System Architecture](02-system-architecture.md) |
| 03 | [Multi-Tenant Architecture](03-multi-tenant-architecture.md) |
| 04 | [Database ERD](04-database-erd.md) |
| 05 | [Prisma Schema notes](05-prisma-schema.md) (schema: [`prisma/schema.prisma`](../prisma/schema.prisma), validated with Prisma 7) |
| 06 | [Backend Module Structure](06-backend-modules.md) |
| 07 | [Frontend Sitemap](07-frontend-sitemap.md) |
| 08 | [API Specification](08-api-specification.md) |
| 09 | [User Roles Matrix](09-user-roles-matrix.md) |
| 10 | [Subscriptions & Entitlements](10-subscriptions-entitlements.md) |
| 11 | [Security Architecture](11-security-architecture.md) |
| 12 | [Development Roadmap](12-development-roadmap.md) |

## Status

Phase 1 (design) complete and awaiting approval. No application code has been written.

## Decisions needed before implementation

1. **Test runner:** the prompt names Jest. Current NestJS/Prisma releases are ESM-first, where Jest needs
   experimental flags. Proposal: **Vitest** (Jest-compatible API, works with Supertest and RTL); Playwright for E2E.
2. **Repository:** a GitHub repository for LabFlow must be created by the owner (e.g. `labflow`) so it can be
   attached to the session and pushed.
3. **Reuse from the single-lab project:** port generic infrastructure (OTP, sessions, CSRF, rate limiter,
   messaging queue, WhatsApp driver, encrypted storage, slot engine, Arabic search) with all branding removed.
4. **Providers:** subscription billing gateway, patient payment gateways, SMS provider, email provider.
5. **Platform domain and hosting region** (affects custom-domain TLS, data residency, backups).
6. **Default data retention periods** per data class (clinical, financial, access logs).
