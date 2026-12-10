# 04 — Database ERD

The full, validated schema is [`prisma/schema.prisma`](../prisma/schema.prisma) — **99 models, 53 enums**
(`prisma validate` passes). The diagrams below show the main entities and relations per domain; audit,
sequence and settings tables are omitted for readability.

Legend: every tenant-owned table carries `tenantId`; relations between tenant tables are composite
`(tenantId, xId) → (tenantId, id)`, so a row can only point at rows of the **same** tenant.

## 1. Platform and tenancy

```mermaid
erDiagram
  PlatformUser ||--o{ PlatformAuditLog : writes
  PlatformUser ||--o{ ImpersonationSession : opens
  SubscriptionPlan ||--o{ PlanPrice : "priced as"
  SubscriptionPlan ||--o{ PlanEntitlement : grants
  Feature ||--o{ PlanEntitlement : "is granted by"
  Feature ||--o{ TenantEntitlementOverride : "is overridden by"
  Tenant ||--o{ TenantDomain : "is served on"
  Tenant ||--|| TenantBranding : "is branded by"
  Tenant ||--o{ Subscription : subscribes
  SubscriptionPlan ||--o{ Subscription : "is chosen in"
  Subscription ||--o{ SubscriptionInvoice : bills
  SubscriptionInvoice ||--o{ SubscriptionPayment : "is paid by"
  Tenant ||--o{ TenantEntitlementOverride : "has deal"
  Tenant ||--o{ UsageCounter : "uses"
  Tenant ||--o{ ImpersonationSession : "is supported in"

  Tenant {
    uuid id PK
    string slug UK
    enum status
    string nameAr
    string nameEn
    string currency
    string timezone
  }
  TenantDomain {
    uuid id PK
    string hostname UK
    enum type "SUBDOMAIN|CUSTOM"
    enum status
  }
  Subscription {
    uuid id PK
    uuid tenantId FK
    uuid planId FK
    enum status
    datetime currentPeriodEnd
    datetime trialEndsAt
    datetime graceEndsAt
  }
  PlanEntitlement {
    uuid planId PK
    string featureKey PK
    bool enabled
    bigint limitValue
  }
```

## 2. Organisation, users and RBAC

```mermaid
erDiagram
  Tenant ||--o{ Branch : operates
  Tenant ||--o{ User : employs
  Tenant ||--o{ Role : defines
  Branch ||--o{ BranchWorkingHours : opens
  Branch ||--o{ BranchClosure : closes
  User ||--o| Employee : "has HR profile"
  User ||--o{ UserRole : holds
  Role ||--o{ UserRole : "assigned via"
  Branch ||--o{ UserRole : "scopes"
  Role ||--o{ RolePermission : contains
  Permission ||--o{ RolePermission : "granted in"
  User ||--o{ UserBranch : "works in"
  Branch ||--o{ UserBranch : staffs
  User ||--o| CollectorProfile : "acts as collector"
  User ||--o| Doctor : "doctor portal login"

  User {
    uuid id PK
    uuid tenantId FK
    string email "UK per tenant"
    string phone "UK per tenant"
    bool mfaEnabled
    bool isOwner
  }
  Role {
    uuid id PK
    string key "UK per tenant"
    bool isSystem
    bool branchScoped
  }
  Permission {
    string key PK "e.g. results.approve"
    bool isSensitive "MFA required"
  }
```

## 3. Patients, doctors and consent

```mermaid
erDiagram
  PatientAccount ||--o{ FamilyLink : manages
  Patient ||--o{ FamilyLink : "belongs to"
  Patient ||--o| PatientMedicalProfile : has
  Patient ||--o{ PatientNote : "noted in"
  PatientAccount ||--o{ PatientConsent : gives
  Patient ||--o{ PatientConsent : "is subject of"
  Doctor ||--o{ PatientConsent : "is granted access in"
  Doctor ||--o{ DoctorPatientAccess : "may view"
  Patient ||--o{ DoctorPatientAccess : "is visible through"
  PatientConsent ||--o{ DoctorPatientAccess : authorises
  Doctor ||--o{ DoctorContract : signs
  DoctorContract ||--o{ DoctorContractDocument : "is documented by"
  DoctorContract ||--o{ DoctorServicePayment : "pays documented services"
  PatientAccount ||--o{ DataSubjectRequest : requests

  Patient {
    uuid id PK
    string patientNo "UK per tenant"
    string fullNameAr
    enum sex
    date birthDate
  }
  FamilyLink {
    uuid accountId PK
    uuid patientId PK
    enum relation
  }
  DoctorContract {
    uuid id PK
    enum type "documented services only"
    decimal fixedFeeAmount "never a percentage"
    enum status
  }
```

## 4. Catalog, booking and home collection

```mermaid
erDiagram
  TestCategory ||--o{ Test : groups
  SpecimenType ||--o{ Test : "is required by"
  ContainerType ||--o{ Test : "is collected in"
  Test ||--o{ TestReferenceRange : "is interpreted by"
  Test ||--o{ TestOption : offers
  Test ||--o{ TestBranchAvailability : "is offered at"
  Branch ||--o{ TestBranchAvailability : offers
  TestPackage ||--o{ TestPackageItem : contains
  Test ||--o{ TestPackageItem : "is part of"
  Test ||--o{ PriceHistory : "price changed"
  Branch ||--o{ CoverageZone : covers
  CoverageZone ||--o{ CollectorZone : "is served by"
  CollectorProfile ||--o{ CollectorZone : serves
  Patient ||--o{ Appointment : books
  Branch ||--o{ Appointment : hosts
  Appointment ||--o| HomeVisit : "is fulfilled by"
  CoverageZone ||--o{ HomeVisit : "is located in"
  CollectorProfile ||--o{ HomeVisit : performs
  HomeVisit ||--o{ HomeVisitEvent : "tracked by"

  Test {
    uuid id PK
    string code "UK per tenant"
    decimal price
    decimal internalCost
    int fastingHours
    int turnaroundHours
    bool isOutsourced
  }
  TestReferenceRange {
    uuid id PK
    string unit
    enum sex
    int ageMinDays
    decimal low
    decimal high
    decimal criticalLow
    decimal criticalHigh
    enum status "DRAFT|APPROVED"
    uuid reviewedById
  }
  Appointment {
    uuid id PK
    enum type "BRANCH|HOME|WALK_IN"
    datetime scheduledStart
    string capacityKey
    enum status
  }
```

## 5. LIMS — orders, specimens, results, reports

```mermaid
erDiagram
  Patient ||--o{ Order : has
  Appointment ||--o| Order : "becomes"
  Doctor ||--o{ Order : "referred (statistics)"
  Order ||--o{ OrderItem : contains
  OrderItem ||--o{ OrderItem : "package children"
  Order ||--o{ Specimen : "is sampled by"
  Specimen ||--o{ OrderItem : "is tested for"
  Specimen ||--o{ SpecimenEvent : "chain of custody"
  Specimen ||--o{ Specimen : "aliquots / recollections"
  RejectionReason ||--o{ Specimen : rejects
  OrderItem ||--|| Result : produces
  Result ||--o{ ResultVersion : "history"
  Result ||--o{ ResultApproval : "review & approval"
  TestReferenceRange ||--o{ Result : "snapshot from"
  Instrument ||--o{ Result : measures
  Instrument ||--o{ InstrumentTestMapping : maps
  Order ||--o{ Report : "rendered as"
  Report ||--o{ Report : amends
  Report ||--o{ ReportAccessLink : "shared through"

  Specimen {
    uuid id PK
    string barcode "UK per tenant"
    enum status
    datetime collectedAt
    uuid collectedById
    datetime receivedAt
    uuid rejectionReasonId
  }
  Result {
    uuid id PK
    decimal valueNumeric
    string unit
    decimal refLow
    decimal refHigh
    enum flag
    bool isCritical
    enum status
    int currentVersion
  }
  Report {
    uuid id PK
    int version
    enum status "FINAL|AMENDED|REVOKED"
    string verificationCode "QR"
  }
```

## 6. Finance and inventory

```mermaid
erDiagram
  Order ||--o{ Invoice : "is billed by"
  Invoice ||--o{ InvoiceLine : itemises
  Invoice ||--o{ Payment : "is settled by"
  Payment ||--o{ Refund : "is refunded by"
  CashSession ||--o{ Payment : collects
  Branch ||--o{ CashSession : "closes daily"
  ExpenseCategory ||--o{ Expense : classifies
  Supplier ||--o{ Expense : "is paid via"
  Supplier ||--o{ PurchaseOrder : supplies
  PurchaseOrder ||--o{ PurchaseOrderLine : lists
  Supplier ||--o{ SupplierPayment : receives
  Branch ||--o{ Warehouse : stores
  InventoryItem ||--o{ InventoryBatch : "stocked as"
  Warehouse ||--o{ InventoryBatch : holds
  InventoryItem ||--o{ InventoryMovement : "moves in ledger"
  InventoryBatch ||--o{ InventoryMovement : "moves"

  Invoice {
    uuid id PK
    string invoiceNo "UK per tenant"
    decimal total
    decimal amountPaid
    decimal balanceDue
    enum status
  }
  Payment {
    uuid id PK
    enum method
    decimal amount
    enum status
  }
  InventoryBatch {
    uuid id PK
    string batchNo
    date expiresAt
    decimal quantityOnHand
  }
```

## 7. Integrity rules beyond foreign keys

Enforced in migrations as SQL `CHECK` constraints / triggers (Prisma cannot express them):

| Rule | Mechanism |
| --- | --- |
| Money columns are never negative (except adjustments where noted) | `CHECK (total >= 0)` etc. |
| `Invoice.balanceDue = total - amountPaid` | trigger on Payment/Refund insert/update |
| `OrderItem` has exactly one of `testId` / `packageId` | `CHECK ((testId IS NULL) <> (packageId IS NULL))` |
| `PriceHistory` has exactly one of `testId` / `packageId` | CHECK |
| `Result` value present before status ≥ ENTERED | CHECK on status/value columns |
| `ResultVersion`, `SpecimenEvent`, `InventoryMovement`, `AuditLog`, `PatientConsent` are append-only | `BEFORE UPDATE OR DELETE` trigger raises an exception for the app role |
| Exactly one primary domain per tenant | partial unique index `WHERE isPrimary` |
| Doctor contracts have no percentage/referral-based compensation | no such columns exist; `fixedFeeAmount` only |
| Hot tables partitioned by month | `AuditLog`, `Notification`, `SpecimenEvent` (declarative partitioning in SQL migration) |
| Row Level Security on every tenant table | `ENABLE/FORCE ROW LEVEL SECURITY` + `tenant_isolation` policy (see doc 03) |
