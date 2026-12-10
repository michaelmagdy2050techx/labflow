# 05 — Prisma Schema

The complete schema lives in [`prisma/schema.prisma`](../prisma/schema.prisma) and validates with
`prisma validate` (Prisma 7.10). It is the source of truth; this page summarises its conventions.

## Inventory

| Domain | Models |
| --- | --- |
| Platform | PlatformUser, PlatformSetting, PlatformIntegration, LegalDocument, PlatformAuditLog, Permission |
| Plans & billing | SubscriptionPlan, PlanPrice, Feature, PlanEntitlement, Subscription, TenantEntitlementOverride, SubscriptionInvoice, SubscriptionPayment, UsageCounter |
| Tenancy | Tenant, TenantDomain, TenantBranding, TenantSetting, TenantSequence, ImpersonationSession |
| Identity | AuthSession, OtpChallenge, User, Employee, Role, RolePermission, UserRole, UserBranch, ApiKey |
| Organisation | Branch, BranchWorkingHours, BranchClosure, CapacityUsage |
| Patients | PatientAccount, Patient, FamilyLink, PatientMedicalProfile, PatientNote, PatientConsent, DataSubjectRequest |
| Doctors | Doctor, DoctorContract, DoctorContractDocument, DoctorServicePayment, DoctorPatientAccess |
| Catalog | TestCategory, SpecimenType, ContainerType, Test, TestReferenceRange, TestOption, TestBranchAvailability, PriceHistory, TestPackage, TestPackageItem, Discount |
| Home collection | CoverageZone, ZoneWorkingHours, CollectorProfile, CollectorZone, CollectorShift, HomeVisit, HomeVisitEvent |
| Booking & orders | Appointment, Order, OrderItem |
| LIMS | RejectionReason, StorageLocation, Specimen, SpecimenEvent, Instrument, InstrumentTestMapping, Result, ResultVersion, ResultApproval, Report, ReportAccessLink |
| Finance | Invoice, InvoiceLine, CashSession, Payment, Refund, ExpenseCategory, Expense |
| Inventory | Supplier, SupplierPayment, Warehouse, InventoryItem, InventoryBatch, InventoryMovement, PurchaseOrder, PurchaseOrderLine |
| Messaging & integrations | NotificationTemplate, Notification, PushDevice, TenantIntegration |
| Files & audit | StoredFile, AuditLog |

## Conventions

1. **IDs** — `uuid(7)` (time-ordered) stored as PostgreSQL `uuid`.
2. **Tenant ownership** — `tenantId uuid NOT NULL` on every tenant table; `@@unique([tenantId, id])` on
   every table that other tenant tables reference.
3. **Composite relations** — `@relation(fields: [tenantId, xId], references: [tenantId, id])`: the database
   rejects cross-tenant references. Optional composite relations use `onDelete: Restrict` (never `SetNull`,
   which would null the tenant column).
4. **Per-tenant uniqueness** — business keys are unique per tenant (`@@unique([tenantId, code])`), so two labs
   can both have test code `CBC` or patient `P-000001`.
5. **Money** — `Decimal(14,2)` with an explicit ISO currency column; quantities `Decimal(14,3)`; lab values
   `Decimal(18,6)`.
6. **Bilingual content** — `nameAr` / `nameEn` (and `descriptionAr/En`, `preparationAr/En`) on catalog and
   configuration entities.
7. **Immutable history** — versions, events, movements, consents and audit rows are append-only (enforced by
   triggers in SQL migrations, see doc 04 §7).
8. **No PHI in messaging tables** — `Notification.payload` holds template variables only (names, links, dates).
9. **What Prisma cannot express** (RLS policies, CHECK constraints, partitions, append-only triggers, partial
   unique indexes) lives in hand-written SQL migrations next to the generated ones.
