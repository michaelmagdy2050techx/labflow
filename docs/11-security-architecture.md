# 11 — Security Architecture

## 1. Threat model (top risks)

| # | Threat | Primary controls |
| --- | --- | --- |
| T1 | One laboratory reads or alters another laboratory's data | Six-layer tenant isolation (doc 03), composite FKs, RLS, cross-tenant test suite on every route |
| T2 | Stolen staff credentials approve results or move money | MFA mandatory for sensitive roles, step-up MFA for sensitive actions, session revocation, anomaly alerts |
| T3 | Patient results exposed through messaging | No PHI in WhatsApp/SMS/email; time-limited tokenised links + OTP; links revocable |
| T4 | Insider abuse (curiosity browsing) | Least privilege, branch scoping, every patient/result view audited, audit review reports |
| T5 | Platform staff overreach | No tenant data access except audited, time-boxed, read-only-by-default impersonation the tenant can see and disable |
| T6 | Credential leakage of tenant integrations | Envelope encryption, write-only secrets in UI, rotation, never logged |
| T7 | Account takeover of patients | OTP rate limits, attempt limits, device/session list, refresh-token reuse detection |
| T8 | Injection / XSS / CSRF / SSRF | Prisma parameterisation, Zod validation, CSP, output encoding, CSRF tokens, egress allow-list for adapters |
| T9 | Malicious uploads | Type sniffing (magic bytes), size limits, PDF/image only where expected, antivirus scan hook, stored encrypted, never served inline from storage |
| T10 | Data loss | PITR backups, encrypted off-site copies, restore drills, object versioning |

## 2. Identity and authentication

| Actor | Primary factor | Second factor | Session |
| --- | --- | --- | --- |
| Platform user | Email + password (argon2id) | **TOTP mandatory** | 8 h refresh, 10 min access token, platform host only |
| Lab staff | Email/phone + password | TOTP (mandatory for sensitive roles); OTP fallback via WhatsApp/SMS where TOTP not possible | 12 h refresh (configurable), 15 min access |
| Collector (mobile) | Phone + password | OTP on new device | Device-bound refresh in secure storage, revocable remotely |
| Doctor | Email/phone + password | TOTP or OTP | 12 h |
| Patient | Phone + OTP (WhatsApp → SMS fallback) | — (OTP is the factor) | 30 days refresh, 15 min access |

- Access tokens: short-lived JWT (HS256 with a server-side secret: only the API issues and verifies them;
  switch to EdDSA if another service must verify tokens), audience per actor type, claims `sub, tid, typ, sid, perms_v` (permissions version, so role
  changes take effect immediately via a cache check).
- Refresh tokens: opaque, stored hashed, **rotated on every use**; reuse of a rotated token revokes the whole
  session family and alerts the user.
- Web: tokens only in `httpOnly; Secure; SameSite=Lax` host-only cookies (no `localStorage`). Mobile: secure storage.
- Password policy: ≥ 10 chars, breached-password check (k-anonymity API or local list), lockout with
  exponential backoff, rate limits per account and IP.
- Step-up: sensitive permissions (doc 09 §5) require an MFA verification within the last 12 h.

## 3. Authorization

- RBAC with permission catalog, tenant-defined roles, branch-scoped assignments; deny by default.
- Resource policies on top of RBAC (ownership, separation of duties, consent checks for doctors, patient
  family-link checks).
- Entitlements are **not** permissions: both must pass.
- Every authorization denial returns `404` for resources of other tenants/branches (no existence leaks) and
  `403` only for in-scope resources the actor lacks permission for.

## 4. Data protection

| Data | At rest | In transit | Notes |
| --- | --- | --- | --- |
| Database | Managed-disk encryption; backups encrypted | TLS 1.2+ (verify-full) | RLS + composite FKs |
| Files (reports, documents) | AES-256-GCM per file with per-tenant data key (envelope: DEK encrypted by KMS/master key), AAD = object key | TLS | Served only through API after authorisation; `no-store` |
| Integration credentials, MFA secrets, instrument configs | AES-256-GCM with tenant DEK | — | Write-only in UI; masked display |
| Highly sensitive patient fields (national ID) | Column-level encryption + blind index for lookup | — | Optional per tenant |
| Logs | No PHI; IDs only; 30-day retention in hot store | TLS | Redaction middleware |

Key management: platform master key in a KMS (or HashiCorp Vault / cloud KMS); tenant DEKs rotated yearly or
on demand; key version stored with each ciphertext for re-encryption.

## 5. Application security controls

| Control | Implementation |
| --- | --- |
| Input validation | Zod strict schemas for every body/query/param; IDs must be UUIDs; enums allow-listed |
| SQL injection | Prisma parameterised queries; raw SQL only via tagged templates in the database module; lint bans `$queryRawUnsafe` |
| XSS | React escaping; rich text (templates) sanitised server-side (allow-list); strict CSP with nonces; `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `frame-ancestors 'none'` |
| CSRF | Double-submit token on cookie-authenticated unsafe requests; SameSite cookies |
| SSRF | Adapters call only allow-listed hosts; webhook/test endpoints cannot target private IP ranges |
| Rate limiting | Redis sliding window per tenant + actor + IP + route class; stricter on OTP, login, search, booking, public endpoints; per-tenant fair-share on queues |
| File uploads | Size and type limits per purpose, magic-byte verification, image re-encoding, PDF structure check, AV scan hook (ClamAV) before availability |
| Webhooks | HMAC signature verification, timestamp tolerance, replay protection (idempotency store) |
| Secrets | Never in code; environment/secret manager; `.env.example` without values; startup validation refuses insecure production config |
| Dependencies | Lockfile, Renovate, `pnpm audit`/OSV scan, container image scanning, SBOM |
| Headers/TLS | HSTS preload, TLS via Caddy, on-demand TLS only for verified domains |

## 6. Audit logging

- `AuditLog` records: actor (type, id, impersonator), action, entity, branch, IP, user agent, before/after for
  changes (PHI fields hashed or omitted from `before/after`, only field names listed), timestamp.
- **Always audited:** patient record views, result views/entries/reviews/approvals/releases/amendments, report
  downloads and link opens, exports, financial operations (payments, refunds, discounts above threshold,
  voids, closings), permission and role changes, integration changes, settings, logins (success/failure),
  impersonation.
- Tamper evidence: per-tenant hash chain (`hash = SHA-256(prevHash || canonical row)`); a nightly job verifies
  chains and alerts on breaks; append-only enforced by DB trigger; exports signed.
- Retention: configurable per tenant (default 7 years for clinical/financial events, 1 year for access events),
  partitioned by month.

## 7. Privacy and compliance (Egypt PDPL 151/2020 baseline)

| Requirement | Implementation |
| --- | --- |
| Lawful basis & explicit consent | Versioned policies per tenant; `PatientConsent` append-only with IP/time; separate consent for marketing and for doctor access |
| Data minimisation | Collectors see name, address, phone, tests and tubes only; doctors only consented patients; platform staff no PHI |
| Subject rights | Export (JSON + PDFs), erasure request → anonymise identity while retaining medical/financial records required by law, or hard delete where allowed |
| Retention | Tenant-configurable retention for each data class; automated purge jobs; legal hold flag |
| Breach response | Security event alerts, runbook, tenant notification tooling with affected-record queries |
| Processor agreements | Platform ↔ lab DPA template (LegalDocument type `DPA`) accepted at registration |
| Cross-border | Single-region hosting; region documented per deployment |

## 8. Infrastructure security

- Private network for database and Redis; only the reverse proxy is public.
- Separate database roles: `labflow_migrator` (DDL), `labflow_app` (RLS-enforced), `labflow_platform`
  (cross-tenant platform jobs, read-mostly, audited), `labflow_readonly` (analytics replica).
- Containers run as non-root, read-only file systems where possible, minimal base images.
- Backups: PostgreSQL PITR (WAL archiving) + daily encrypted logical backups to a separate account/region;
  object storage versioning; monthly restore drill with checksum verification.
- Monitoring & alerting: auth anomalies (many failed logins, reuse detection), cross-tenant denial spikes,
  queue backlogs, error rates, certificate expiry, backup failures.

## 9. Security testing

| Layer | What runs |
| --- | --- |
| Unit | Policies, entitlement evaluator, crypto helpers, money math |
| API (Supertest) | Auth flows, MFA, rotation/reuse, CSRF, rate limits, permissions per role, separation of duties |
| Cross-tenant suite | Generated from OpenAPI: every tenant route × attack patterns (doc 03 §12), DB-level FK and RLS checks, sockets, storage, jobs |
| E2E (Playwright) | Critical journeys under each role, including denied paths |
| Static | ESLint security rules, TypeScript strict, Semgrep rules (raw SQL, unsafe redirects, PHI in logs) |
| Dependency & image | OSV/`pnpm audit`, Trivy |
| Dynamic | OWASP ZAP baseline against staging on each release |
| External | Penetration test before commercial launch and yearly |
