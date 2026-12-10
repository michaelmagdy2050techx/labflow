# 10 — Subscription and Feature Entitlement Design

## 1. Model

```mermaid
flowchart LR
  F[Feature catalog<br/>key · type BOOLEAN|LIMIT] --> PE[PlanEntitlement<br/>enabled · limitValue]
  P[SubscriptionPlan] --> PE
  P --> PP[PlanPrice<br/>interval · currency · amount]
  S[Subscription<br/>status · period · trial · grace] --> P
  O[TenantEntitlementOverride<br/>enterprise deals, expiring] --> EV
  PE --> EV{{Entitlement evaluator}}
  S --> EV
  U[UsageCounter] --> EV
  EV --> G[EntitlementGuard / @RequireFeature / @RequireLimit]
  EV --> UI[/auth/me → features & limits for UI]
```

Nothing about plans is hardcoded: the code knows **feature keys**; which plan has which feature, and
every limit value, is data edited in the platform console.

## 2. Feature catalog (seeded; extendable)

| Key | Type | Meaning |
| --- | --- | --- |
| `limit.branches` | LIMIT | Active branches |
| `limit.users` | LIMIT | Active staff users |
| `limit.orders_monthly` | LIMIT | Orders created per calendar month |
| `limit.patient_accounts` | LIMIT | Patient portal accounts (null = unlimited) |
| `limit.storage_gb` | LIMIT | Encrypted file storage |
| `limit.api_calls_monthly` | LIMIT | API key calls per month |
| `module.online_booking` | BOOLEAN | Public booking & patient portal |
| `module.home_collection` | BOOLEAN | Zones, collectors, collector app |
| `module.lims_advanced` | BOOLEAN | Worklists, technical review stage, aliquots, storage locations |
| `module.inventory` | BOOLEAN | Inventory, purchase orders, suppliers |
| `module.finance_advanced` | BOOLEAN | Expenses, cash reconciliation, supplier payments (basic invoicing always on) |
| `module.doctor_portal` | BOOLEAN | Doctor portal & electronic requests |
| `module.patient_app` | BOOLEAN | Branded patient mobile app |
| `feature.white_label` | BOOLEAN | Custom colors/logo on all surfaces, report branding |
| `feature.remove_powered_by` | BOOLEAN | Hide "Powered by" |
| `feature.custom_domain` | BOOLEAN | Custom domains |
| `feature.advanced_analytics` | BOOLEAN | TAT, cohort, branch comparison, exports |
| `feature.api_access` | BOOLEAN | API keys |
| `feature.instrument_integration` | BOOLEAN | Analyzer gateway |
| `feature.online_payments` | BOOLEAN | Payment gateways for patients |
| `feature.whatsapp` | BOOLEAN | WhatsApp channel |
| `feature.sso` | BOOLEAN | Reserved (SAML/OIDC for enterprise) |

## 3. Example plan configuration (seed — editable, not code)

| Feature | Starter | Professional | Business | Enterprise |
| --- | --- | --- | --- | --- |
| Branches | 1 | 3 | 10 | unlimited |
| Staff users | 5 | 20 | 75 | unlimited |
| Orders / month | 1,500 | 6,000 | 25,000 | unlimited |
| Storage | 10 GB | 50 GB | 250 GB | custom |
| Online booking & portal | ✅ | ✅ | ✅ | ✅ |
| Home collection | — | ✅ | ✅ | ✅ |
| Advanced LIMS | — | ✅ | ✅ | ✅ |
| Inventory | — | — | ✅ | ✅ |
| Advanced finance | — | ✅ | ✅ | ✅ |
| Doctor portal | — | — | ✅ | ✅ |
| Patient app | — | — | ✅ | ✅ |
| White label | basic (logo, colors) | ✅ | ✅ | ✅ |
| Remove "Powered by" | — | — | ✅ | ✅ |
| Custom domain | — | — | ✅ | ✅ |
| Advanced analytics | — | — | ✅ | ✅ |
| API access | — | — | — | ✅ |
| Instrument integration | — | — | ✅ | ✅ |
| Trial | 14 days | 14 days | 14 days | by agreement |

Prices are set per plan, interval and currency in the console (EGP first; USD/SAR/AED possible).

## 4. Evaluation

```ts
effective(feature) =
  override (not expired)               // TenantEntitlementOverride
  ?? planEntitlement(subscription.plan) // PlanEntitlement
  ?? { enabled: false }                 // default deny
```

- Status gate first: `SUSPENDED`, `CANCELLED`, `EXPIRED` → tenant is read-only (`GET` allowed for staff to
  export data, plus billing endpoints); patient-facing booking closed with a neutral message.
  `PAST_DUE`/`GRACE` → full access with banners; `TRIALING` → plan entitlements.
- Cached per tenant in Redis (`t:{id}:entitlements`, 5 min) and invalidated on any plan, override or
  subscription change.
- **Boolean** features: `@RequireFeature('module.inventory')` on controllers; UI hides navigation via `/auth/me`.
- **Limits** checked at the moment of the action that would exceed them, inside the same transaction:

| Limit | Checked when |
| --- | --- |
| `limit.branches` | Creating or reactivating a branch |
| `limit.users` | Inviting/activating a user |
| `limit.orders_monthly` | Creating an order (counter in `UsageCounter`, incremented atomically) |
| `limit.storage_gb` | Uploading a file (gauge updated on upload/delete) |
| `limit.api_calls_monthly` | API-key requests (Redis counter flushed to `UsageCounter`) |

Over-limit responses: `402 PLAN_LIMIT_REACHED` with `{ feature, limit, usage, upgradeUrl }`. Orders have a
soft buffer (configurable, default 5 %) with an urgent banner, so a lab is never blocked mid-day from
registering a patient sample; patient safety comes before billing.

## 5. Subscription lifecycle

```mermaid
stateDiagram-v2
  [*] --> PENDING_APPROVAL: lab registers
  PENDING_APPROVAL --> REJECTED: platform rejects
  PENDING_APPROVAL --> TRIALING: approved (trial plan)
  PENDING_APPROVAL --> ACTIVE: approved (paid upfront)
  TRIALING --> ACTIVE: payment succeeds
  TRIALING --> EXPIRED: trial ends, no payment
  ACTIVE --> ACTIVE: renewal paid
  ACTIVE --> PAST_DUE: renewal invoice unpaid at period end
  PAST_DUE --> GRACE: reminders sent
  GRACE --> ACTIVE: payment received
  GRACE --> SUSPENDED: grace period ends
  SUSPENDED --> ACTIVE: payment received / reactivated
  ACTIVE --> CANCELLED: cancel (immediately or at period end)
  CANCELLED --> ACTIVE: resubscribe
  EXPIRED --> ACTIVE: subscribe
  SUSPENDED --> [*]: retention expiry → tenant deletion workflow
```

Tenant status mirrors the subscription (`TRIAL`, `ACTIVE`, `PAST_DUE`, `SUSPENDED`, `CANCELLED`) plus
platform-only states (`PENDING_APPROVAL`, `REJECTED`, `PENDING_DELETION`).

### Billing jobs (daily, idempotent)

1. Issue renewal invoices N days before `currentPeriodEnd` (configurable, default 7).
2. Attempt automatic charge where a saved payment method exists (gateway adapter).
3. Trial reminders at T-7, T-3, T-1; expiry at T.
4. Period end without payment → `PAST_DUE`; after reminders → `GRACE` (default 7 days); after grace → `SUSPENDED`.
5. Apply scheduled downgrades at period end.
6. Retention: suspended/cancelled tenants are kept read-only for the retention period (default 90 days),
   then `PENDING_DELETION` with owner notification and data-export link, then hard deletion (storage objects
   included); platform keeps billing records and an anonymised audit trail.

### Plan changes

| Change | Behaviour |
| --- | --- |
| Upgrade | Immediate; prorated invoice for the remainder of the period; entitlements refresh at once |
| Downgrade | Scheduled for period end; **blocked** if current usage exceeds the target plan's limits (UI lists what to reduce, e.g. "deactivate 2 branches") |
| Interval change (monthly ↔ annual) | At period end, or immediately with proration for upgrades to annual |
| Cancel | At period end by default; immediate cancel → read-only, no refund unless platform policy says so |

## 6. Platform metrics definitions

| Metric | Definition |
| --- | --- |
| MRR | Σ active subscriptions' price normalised to monthly (annual / 12), in reporting currency at a stored FX rate |
| ARR | MRR × 12 |
| Renewals | Subscriptions whose period rolled over with a paid invoice in the period |
| Churn rate (logo) | Tenants that moved from ACTIVE to CANCELLED/EXPIRED/SUSPENDED in the month ÷ ACTIVE at month start |
| Revenue churn | Lost MRR ÷ MRR at month start |
| Plan distribution | Count of ACTIVE + TRIALING tenants per plan |
