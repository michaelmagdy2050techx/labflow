# 08 — API Endpoint Specification

## 1. Conventions

| Topic | Convention |
| --- | --- |
| Base path | `/api/v1` (versioned; breaking changes → `/api/v2`, v1 kept for ≥ 12 months) |
| Tenant | Resolved from host (or verified `X-Tenant` hint for mobile). **Never** from body/query. |
| Auth | Web: httpOnly cookies + `x-csrf-token` on unsafe methods. Mobile/API keys: `Authorization: Bearer`. |
| Content | JSON; uploads `multipart/form-data`; PDF/CSV downloads stream with `Cache-Control: no-store` |
| Validation | Zod schemas from `packages/contracts`; unknown fields rejected (`strict`) |
| Errors | `{ "error": { "code": "RESULT_ALREADY_RELEASED", "message": "<localised>", "details": … } }` with HTTP status |
| Pagination | `?page=1&pageSize=50` (max 200) or `?cursor=…&limit=…` for feeds; response `{ items, page, pageSize, total }` |
| Filtering | `?filter[status]=RELEASED&filter[branchId]=…&q=search`; allow-listed fields per endpoint |
| Sorting | `?sort=-createdAt,name` (allow-listed) |
| Idempotency | `Idempotency-Key` header on payments, refunds, bookings, order creation |
| Concurrency | `ETag`/`If-Match` on catalog, results and settings updates |
| Rate limits | Per tenant + per user/IP; OTP, login, search, booking and public endpoints have stricter limits; `429` with `Retry-After` |
| Docs | OpenAPI 3.1 at `/api/docs` (non-production) generated from Zod contracts |
| Money | Strings in JSON (`"125.50"`) with `currency`, to avoid float parsing |

Legend for the **Auth** column: `public` (tenant host, no login) · `patient` · `doctor` · `staff:<permission>` ·
`platform:<role>` · `collector` (staff with collector role) · `key:<scope>` (API key).
`[F:feature]` marks plan-gated endpoints.

## 2. Auth

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/auth/csrf` | public | Issue CSRF token |
| POST | `/auth/staff/login` | public | Email/phone + password → MFA challenge or session |
| POST | `/auth/staff/mfa/verify` | public (challenge) | TOTP/OTP second factor |
| POST | `/auth/staff/mfa/enroll` · `/confirm` | staff | Enrol TOTP |
| POST | `/auth/staff/password/forgot` · `/reset` | public | Password reset by OTP/email link |
| POST | `/auth/patient/otp` · `/verify` | public | Patient OTP login (privacy consent on first login) |
| POST | `/auth/doctor/login` · `/mfa/verify` | public | Doctor portal login |
| POST | `/auth/{kind}/refresh` | cookie/refresh token | Rotate refresh token (reuse → revoke all) |
| POST | `/auth/{kind}/logout` | any | Revoke session |
| GET | `/auth/me` | any | Current actor, tenant, permissions, features, branches |
| GET/DELETE | `/auth/sessions` · `/auth/sessions/{id}` | any | List / revoke own sessions |
| POST | `/platform/auth/login` · `/mfa/verify` · `/refresh` · `/logout` | public (platform host) | Platform login (MFA mandatory) |

## 3. Platform (console host only)

| Method | Path | Auth |
| --- | --- | --- |
| GET | `/platform/analytics/overview` (labs by status, MRR, ARR, churn, plan mix) | platform:* |
| GET | `/platform/analytics/usage` (storage, API, orders by tenant) | platform:* |
| GET/POST | `/platform/tenants` | read: platform:*, create: SUPER_ADMIN |
| GET/PATCH | `/platform/tenants/{id}` | read: *, update: SUPER_ADMIN |
| POST | `/platform/tenants/{id}/approve` · `/reject` | SUPER_ADMIN |
| POST | `/platform/tenants/{id}/suspend` · `/reactivate` | SUPER_ADMIN |
| POST | `/platform/tenants/{id}/schedule-deletion` · `/cancel-deletion` | SUPER_ADMIN |
| GET | `/platform/tenants/{id}/usage` · `/activity` | platform:* |
| GET/POST/DELETE | `/platform/tenants/{id}/domains` · `/{domainId}` · `/{domainId}/verify` | SUPER_ADMIN, SUPPORT |
| GET/PUT | `/platform/tenants/{id}/subscription` (change plan, cancel, extend trial/grace) | SUPER_ADMIN, BILLING |
| GET/PUT/DELETE | `/platform/tenants/{id}/overrides/{featureKey}` | SUPER_ADMIN |
| GET | `/platform/tenants/{id}/invoices` | SUPER_ADMIN, BILLING |
| POST | `/platform/invoices/{id}/payments` (record manual payment) · `/void` | BILLING |
| POST | `/platform/tenants/{id}/impersonation` → token · `DELETE /platform/impersonation/{sid}` | SUPPORT, SUPER_ADMIN |
| GET/POST/PATCH | `/platform/plans` · `/{id}` · `/{id}/prices` | SUPER_ADMIN |
| PUT | `/platform/plans/{id}/entitlements` (bulk matrix) | SUPER_ADMIN |
| GET/POST/PATCH | `/platform/features` · `/{key}` | SUPER_ADMIN |
| GET/PATCH | `/platform/settings` · `/platform/integrations/{provider}` · `/test` | SUPER_ADMIN |
| GET/POST | `/platform/legal-documents` | SUPER_ADMIN |
| GET/POST/PATCH | `/platform/users` · `/{id}` | SUPER_ADMIN |
| GET | `/platform/audit-logs` | SUPER_ADMIN |
| GET | `/internal/tls/ask?domain=` | Caddy only (network-restricted) |

## 4. Public registration and tenant-public endpoints

| Method | Path | Auth |
| --- | --- | --- |
| GET | `/public/plans` | public (marketing host) |
| POST | `/public/registrations` · `/public/registrations/otp` | public |
| GET | `/public/tenant` (branding, names, locales, contact, enabled public features) | public (tenant host) |
| GET | `/public/tenant/logo`: the lab's logo (cached one hour; `branding.logoUrl` changes with each new logo) | public (tenant host) |
| GET | `/public/catalog/tests?q=&category=` · `/tests/{slug}` · `/packages` · `/packages/{slug}` · `/categories` | public |
| GET | `/public/branches` · `/public/coverage/zone-for?lat=&lng=` | public |
| GET | `/public/availability?type=BRANCH|HOME&resourceId=&from=&days=` | public |
| POST | `/public/booking/quote` (cart pricing, discounts, visit fee, preparation) | public |
| POST | `/public/booking/otp` · `POST /public/booking` (Idempotency-Key) | public |
| POST | `/public/track` `{token}` (home visit progress from the link the lab sends: steps, collector first name, a distance rounded to 0.5 km while on the way; no address, coordinates or medical data) | public (tenant host) [F:home_collection] |
| POST | `/public/results/open` · `/code` · `/verify` · `/verify-receipt` · `/report` · `/report/pdf` (result link: the token, then an email code or the receipt code, then a 30-minute access token for the report and its PDF) | public (tenant host) |
| GET | `/public/verify/{code}` (report authenticity, no values) | public |
| GET | `/public/privacy-policy` (the lab's privacy policy in force, or `null`) | public (tenant host) |
| POST | `/webhooks/{provider}/{integrationId}` (WhatsApp status, payment callbacks) | signature-verified |

## 5. Tenant administration

| Method | Path | Auth |
| --- | --- | --- |
| GET/PATCH | `/tenant/profile` · `/tenant/settings` | staff:settings.manage |
| GET/PUT | `/lab/branding` `{primaryColor, reportFooterAr}`: `primaryColor` is `#rrggbb` with contrast ≥ 4.5 against white (buttons carry white text), or `null` for the app's own colour; footer up to 300 characters and 4 lines, printed under every new report. Lab-wide only; audited | staff:settings.branding (all branches) |
| PUT/DELETE | `/lab/branding/logo`: PNG, JPEG or WEBP as the raw body, up to 1 MB; stored encrypted; the old file is retired. Reports already made keep the logo they were made with | staff:settings.branding (all branches) |
| GET/POST/DELETE | `/tenant/domains` · `/{id}` · `/{id}/verify` [F:custom_domain] | staff:settings.domains |
| GET | `/tenant/subscription` · `/usage` · `/invoices` · `/invoices/{id}/pdf` | owner, staff:billing.manage |
| POST | `/tenant/subscription/change-plan` · `/cancel` · `/resume` · `/invoices/{id}/pay` | owner, staff:billing.manage |
| GET/PATCH | `/tenant/support-access` · GET `/tenant/support-sessions` | owner |
| GET/POST/PATCH | `/branches` · `/{id}` · `/{id}/hours` · `/{id}/closures` | staff:branches.* [limit.branches] |
| GET/POST/PATCH | `/users` · `/{id}` · `/{id}/roles` · `/{id}/branches` · `/{id}/disable` · `/{id}/reset-mfa` | staff:employees.* [limit.users] |
| POST | `/users/invitations` · `/users/invitations/{token}/accept` | staff:employees.create / public |
| GET/POST/PATCH | `/employees` · `/{id}` | staff:employees.* |
| GET/POST/PATCH/DELETE | `/roles` · `/{id}` · `/{id}/permissions`; GET `/permissions`; GET `/role-templates` | staff:roles.* |
| GET/POST/DELETE | `/api-keys` [F:api_access] | staff:integrations.manage |

## 6. Patients and doctors

| Method | Path | Auth |
| --- | --- | --- |
| GET/POST | `/patients?q=` · `/patients/{id}` (PATCH) | staff:patients.read / create / update |
| GET | `/patients/{id}/timeline` (appointments, orders, results, payments, home visits) | staff:patients.read |
| GET/PUT | `/patients/{id}/medical-profile` | staff:patients.medical |
| GET/POST | `/patients/{id}/notes` | staff:patients.notes.read / write |
| GET/POST | `/patients/{id}/family` · DELETE `/patients/{id}/family/{patientId}` | staff:patients.update |
| GET | `/patients/{id}/trends?testId=` values the patient was given (released or amended), one series per test and unit, oldest first, with the flag and normal range of each value; only orders the reader may open; each view is audited | staff:results.read |
| GET | `/patients/{id}/consents` (privacy policy, result messages, offers: state incl. never decided; doctor access per doctor; history with who recorded each decision) | staff:patients.read |
| POST | `/patients/{id}/consents` `{type, granted, doctorId?, expiresOn?, policyVersion?}`: a new append-only entry, `changed: false` when nothing changes | staff:patients.consents |
| GET | `/privacy-policy` · `/privacy-policy/versions/{version}` | staff:patients.read or settings.manage |
| POST | `/privacy-policy` `{content}`: publishes the next numbered version | staff:settings.manage |
| POST | `/patients/{id}/merge` (duplicate merge, audited) | staff:patients.merge |
| GET/POST | `/data-requests` · `/{id}/complete` · `/{id}/reject` | staff:privacy.manage |
| GET/POST/PATCH | `/doctors` · `/{id}` · `/{id}/portal-access` | staff:doctors.* |
| GET | `/doctors/{id}/referral-stats?from=&to=&branchId=&groupBy=month` | staff:doctors.stats |
| GET/POST/PATCH | `/doctors/{id}/contracts` · `/contracts/{id}` · `/contracts/{id}/documents` · `/contracts/{id}/approve` · `/terminate` | staff:doctors.contracts.* |
| GET/POST | `/contracts/{id}/service-payments` · `/service-payments/{id}/approve` | staff:finance.expenses.approve |

## 7. Catalog

| Method | Path | Auth |
| --- | --- | --- |
| GET/POST/PATCH | `/catalog/categories` · `/specimen-types` · `/container-types` · `/rejection-reasons` | staff:catalog.update |
| GET/POST/PATCH | `/catalog/tests` · `/{id}` (If-Match) | read: staff:catalog.read; write: catalog.update; price fields: catalog.pricing |
| GET | `/catalog/tests/{id}/price-history` | staff:catalog.pricing |
| PUT | `/catalog/tests/{id}/branches` (availability, price overrides) | staff:catalog.pricing |
| GET/POST/PATCH | `/catalog/tests/{id}/reference-ranges` · `/{rangeId}` (DRAFT) | staff:catalog.ranges.edit |
| POST | `/catalog/reference-ranges/{rangeId}/approve` · `/retire` | staff:catalog.ranges.approve (MFA) |
| GET/POST/PATCH | `/catalog/tests/{id}/options` | staff:catalog.update |
| GET/POST/PATCH | `/catalog/packages` · `/{id}` | staff:catalog.update / catalog.pricing |
| GET/POST/PATCH | `/catalog/discounts` · `/{id}` | staff:catalog.discounts |
| POST | `/catalog/import` (CSV/XLSX, async job) · GET `/catalog/import/{jobId}` | staff:catalog.update |

## 8. Appointments and home collection

| Method | Path | Auth |
| --- | --- | --- |
| GET | `/appointments?from=&to=&branchId=&type=&status=` (calendar & list) | staff:appointments.view |
| POST | `/appointments` (phone booking) · `/appointments/walk-in` | staff:appointments.create |
| POST | `/appointments/{id}/confirm` · `/check-in` · `/reschedule` · `/cancel` · `/no-show` | staff:appointments.manage |
| GET/PUT | `/capacity/rules?resource=` · `/capacity/usage?from=&to=` | staff:appointments.configure |
| GET | `/reports/no-shows?from=&to=` | staff:analytics.view |
| GET/POST/PATCH | `/coverage-zones` · `/{id}` · `/{id}/hours` [F:home_collection] | staff:homevisits.configure |
| GET/POST/PATCH | `/collectors` · `/{id}` · `/{id}/zones` · `/{id}/shifts` | staff:homevisits.configure |
| GET | `/home-visits?date=&status=&zoneId=` (dispatch board) | staff:homevisits.dispatch |
| POST | `/home-visits/{id}/assign` · `/reassign` · `/cancel` | staff:homevisits.dispatch |
| GET | `/collector/tasks?date=` · `/collector/tasks/{id}` | collector (own tasks only) |
| POST | `/collector/tasks/{id}/accept` · `/en-route` · `/arrived` · `/collected` · `/delivered` · `/failed` | collector |
| POST | `/collector/tasks/{id}/location` `{latitude, longitude}` (only while on the way, extra pings within 15 s are dropped; cleared on arrival or when the visit ends) | collector (own task) |
| POST | `/home-collection/visits/{id}/track-link` (new patient link, replaces the old one; returns the URL, expiry, a message with no medical data and the WhatsApp number) | staff:homevisits.dispatch |
| POST | `/collector/tasks/{id}/specimens` (scan barcode → register collection) | collector |

## 9. Orders and LIMS

| Method | Path | Auth |
| --- | --- | --- |
| GET/POST | `/orders` · GET `/orders/{id}` [limit.orders_monthly] | staff:orders.read / create |
| POST | `/orders/{id}/items` · DELETE `/orders/{id}/items/{itemId}` · POST `/orders/{id}/cancel` | staff:orders.update / cancel |
| POST | `/orders/{id}/specimens/generate` (from items & specimen rules) | staff:specimens.labels |
| GET | `/specimens?status=&branchId=&barcode=` · `/specimens/{id}` · `/specimens/{id}/events` | staff:specimens.read |
| GET | `/orders/{id}/labels/pdf?specimenId=` · `/orders/{id}/labels/zpl?specimenId=`: one label per tube (rejected tubes left out), at the lab's roll size; ZPL carries the text as a 1-bit picture (Arabic needs no printer fonts) and the barcode as a native Code 128 field; audited | staff:specimens.labels |
| GET/PUT | `/lab/label-settings` (`size`: 50x25, 38x25, 57x32 mm; `dpi`: 203 or 300) | staff:specimens.read / settings.manage |
| POST | `/specimens/{id}/collect` · `/receive` (scan) · `/reject` · `/request-recollection` · `/aliquot` · `/store` · `/send-out` · `/dispose` | staff:specimens.* |
| GET | `/lab/worklists?section=&instrumentId=&status=` | staff:lab.process |
| GET | `/results?status=&branchId=&testId=&critical=` | staff:results.read |
| GET | `/orders/{id}/results`: the result sheet; each result carries `previous` (the value last given for that test in an earlier order the reader may open) and `previousElsewhere` (an earlier value exists only in an order the reader may not open) | staff:results.read |
| PUT | `/results/{id}` (value, unit, comment; If-Match) · POST `/results/bulk` | staff:results.enter |
| GET | `/critical-results?state=open\|done&branchId=`: critical values waiting for a call (oldest first) or told in the last 7 days, scoped to the reader's branches; each with patient and referring-doctor phones, the critical limits, minutes waited, `overdue`, and the calls for the current version · `/critical-results/summary` (`open`, `overdue`) for the nav badge and banner · `/results/{id}/critical` (one value, same shape) | staff:results.read |
| POST | `/results/{id}/critical-calls` (`recipient` DOCTOR/PATIENT/NURSE/OTHER, `name`, `phone?`, `method`, `outcome` REACHED/NO_ANSWER, `readBack`, `note?`): append-only call log; REACHED needs `readBack: true` and marks the value told. Approving a critical value stays blocked (`CRITICAL_NOT_NOTIFIED`) until then; a corrected or recalculated value needs a new call | staff:results.enter |
| GET/PUT | `/lab/critical-settings` (`escalateAfterMinutes` 5–240, `emailManagers`). A scheduler checks every minute and emails, once per value, the active users who can approve in that branch; the email carries the count and a link only (no names, tests or values). The link uses the lab's host and `PUBLIC_WEB_PORT` when set | staff:results.read or settings.manage / settings.manage |
| POST | `/results/{id}/technical-review` (approve/return) | staff:results.review |
| POST | `/results/{id}/approve` · `/orders/{id}/release` (approve + release all approved) | staff:results.approve (MFA) |
| POST | `/results/{id}/amend` (after release: reason → new version → amended report) | staff:results.amend (MFA) |
| GET | `/results/{id}/versions` · `/results/{id}/approvals` | staff:results.read |
| GET | `/orders/{id}/report` · `/orders/{id}/report/pdf`: the current version as A4 PDF with the verification QR; made on first download, kept encrypted as that version's record (`Report.fileId`), the same bytes afterwards; audited | staff:orders.read + reports.read/manage |
| POST | `/reports/{id}/resend` · `/reports/{id}/revoke` | staff:reports.manage |
| GET/POST/PATCH | `/instruments` · `/{id}` · `/{id}/mappings` [F:instrument_integration] | staff:lab.instruments |
| POST | `/instrument-gateway/results` (ASTM/HL7/CSV payload) | key:instrument.results |

## 10. Patient portal (patient session)

Built so far on the lab's host, behind `module.online_booking`. The session is the httpOnly cookie `lf_pt`
(path `/api/v1/portal`), started by a 6-digit code sent to the patient's email; writes need `x-csrf-token`.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/portal/auth/code` · `/portal/auth/verify` · `/portal/auth/logout` | Same answer for known and unknown emails; 5 tries per code; per-email and per-IP limits |
| GET | `/portal/me` | People linked to the account; `waitingForLab` when the lab still has to confirm records under this email |
| POST | `/portal/people` | Adds a new record for the patient or a family member (never claims an existing record) |
| GET/POST | `/portal/bookings` · POST `/portal/bookings/{id}/reschedule` · `/portal/bookings/{id}/cancel` | Re-priced on the server; the lab's notice and open-booking rules apply |
| GET | `/portal/results` · `/portal/results/{orderId}` · `/portal/results/{orderId}/pdf` | Released, non-revoked reports of linked people; the PDF is the same file staff download; each view and download is audited |
| GET | `/portal/invoices` · `/portal/invoices/{id}` | Read-only bills: lines, payments that took money, processed refunds, what is still owed. No staff names, card references or the lab's reasons |
| GET | `/portal/trends/{patientId}` | Results over time for a person on the account: released values only, as the reports show them; audited |
| GET/POST | `/portal/consents` | Consents of the people on the account. Agreeing to the privacy policy needs the version read; doctor access can only be stopped here (granted at the lab) |

Records the lab already holds under the account's email are **not** linked at sign-in. Sign-in files one request per
record, and the record stays hidden from the account until staff approve it:

| Method | Path | Auth |
| --- | --- | --- |
| GET | `/portal-links?status=PENDING\|APPROVED\|REJECTED` · `/portal-links/summary` | staff:patients.update |
| POST | `/portal-links/{id}/approve` (relation to the account holder) · `/portal-links/{id}/reject` (also unlinks an approved record) | staff:patients.update |

The portal shows a home visit's progress at `GET /portal/bookings/{id}/track` (the account's own or linked people's bookings).

Planned, not built yet: removing family members, online payment
(`/invoices/{id}/pay`, needs a payment gateway account), doctor access to results (consents are recorded already), data export and erasure, notification
settings and push devices.

## 11. Doctor portal (doctor token)

| Method | Path |
| --- | --- |
| GET/PATCH | `/doctor/me` |
| GET/POST | `/doctor/requests` (electronic lab request → order in REGISTERED/AWAITING_COLLECTION) |
| GET | `/doctor/patients` (with active consent) · `/doctor/patients/{id}/results` (released only, audited) |
| GET | `/doctor/referral-stats?from=&to=&groupBy=month` |
| GET | `/doctor/contracts` |

## 12. Finance

| Method | Path | Auth |
| --- | --- | --- |
| GET/POST | `/invoices` · `/invoices/{id}` · POST `/invoices/{id}/issue` · `/void` | staff:finance.invoices.* |
| GET | `/invoices/{id}/pdf` · `/receipts/{paymentId}/pdf` | staff:finance.invoices.read |
| POST | `/invoices/{id}/payments` (Idempotency-Key) · POST `/payments/online/init` | staff:finance.payments.create |
| POST | `/payments/{id}/refunds` · `/refunds/{id}/approve` · `/reject` | create: finance.refunds.request; approve: finance.refunds.approve (MFA) |
| POST | `/cash-sessions/open` · `/{id}/close` · `/{id}/reconcile`; GET `/cash-sessions?branchId=` | staff:finance.cash |
| GET | `/finance/balances` · `/finance/daily-closing?date=&branchId=` | staff:finance.view |
| GET/POST/PATCH | `/expenses` · `/{id}` · `/{id}/submit` · `/approve` · `/reject` · `/pay`; `/expense-categories` | staff:finance.expenses.* |
| GET/POST | `/suppliers/{id}/payments` | staff:finance.suppliers |

## 13. Inventory [F:inventory]

| Method | Path | Auth |
| --- | --- | --- |
| GET/POST/PATCH | `/inventory/items` · `/{id}` · `/warehouses` · `/{id}` | staff:inventory.manage |
| GET | `/inventory/stock?warehouseId=&lowStock=true` · `/inventory/batches?expiringWithinDays=` | staff:inventory.view |
| POST | `/inventory/movements` (issue, adjust, waste) · `/inventory/transfers` | staff:inventory.move |
| GET | `/inventory/movements?itemId=&from=&to=` | staff:inventory.view |
| GET/POST/PATCH | `/purchase-orders` · `/{id}` · `/{id}/submit` · `/approve` · `/receive` · `/cancel` | staff:inventory.purchase |
| GET/POST/PATCH | `/suppliers` · `/{id}` | staff:inventory.suppliers |

## 14. Notifications, integrations, analytics, audit, files

| Method | Path | Auth |
| --- | --- | --- |
| GET/PUT | `/notification-templates` · `/{key}/{channel}/{locale}` | staff:notifications.manage |
| GET | `/notifications?status=&channel=&from=` (delivery log) | staff:notifications.view |
| GET/PUT/DELETE | `/integrations` · `/{provider}` · POST `/{provider}/test` | staff:integrations.manage (MFA) |
| GET | `/analytics/overview?branchId=&from=&to=` | staff:dashboard.view |
| GET | `/analytics/operational` (TAT, rejections, workload) · `/financial` · `/commercial` · `/referrals` | staff:analytics.view [F:advanced_analytics for advanced series] |
| GET | `/analytics/export?type=&format=csv` | staff:analytics.export |
| GET | `/audit-logs?entityType=&entityId=&actorId=&action=&from=&to=` · `/audit-logs/export` | staff:audit.view / audit.export |
| POST | `/files` (validated upload) · GET `/files/{id}` (authorised, streamed, decrypted) | per purpose |

## 15. WebSocket

Namespace `/realtime` on the tenant host, authenticated with the same session/token. Events listed in
`06-backend-modules.md` §5.
