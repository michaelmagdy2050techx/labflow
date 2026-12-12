-- CreateEnum
CREATE TYPE "FeeBasis" AS ENUM ('PER_MONTH', 'PER_SESSION', 'PER_DELIVERABLE');

-- AlterTable
ALTER TABLE "DoctorContract" ADD COLUMN     "createdById" UUID NOT NULL,
ADD COLUMN     "terminatedById" UUID,
ADD COLUMN     "terminationReason" TEXT,
ALTER COLUMN "fixedFeeAmount" SET NOT NULL,
ALTER COLUMN "feeCurrency" SET NOT NULL,
DROP COLUMN "feeBasis",
ADD COLUMN     "feeBasis" "FeeBasis" NOT NULL;

-- AlterTable
ALTER TABLE "DoctorServicePayment" ADD COLUMN     "paidById" UUID,
ADD COLUMN     "paymentMethod" "PaymentMethod",
ADD COLUMN     "paymentNo" TEXT NOT NULL,
ADD COLUMN     "paymentReference" TEXT,
ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "units" INTEGER NOT NULL DEFAULT 1,
ALTER COLUMN "servicePeriodStart" SET NOT NULL,
ALTER COLUMN "servicePeriodEnd" SET NOT NULL;

-- CreateIndex
CREATE INDEX "DoctorContract_tenantId_doctorId_idx" ON "DoctorContract"("tenantId", "doctorId");

-- CreateIndex
CREATE INDEX "DoctorContract_tenantId_status_endDate_idx" ON "DoctorContract"("tenantId", "status", "endDate");

-- CreateIndex
CREATE INDEX "DoctorServicePayment_tenantId_contractId_createdAt_idx" ON "DoctorServicePayment"("tenantId", "contractId", "createdAt");

-- CreateIndex
CREATE INDEX "DoctorServicePayment_tenantId_status_createdAt_idx" ON "DoctorServicePayment"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DoctorServicePayment_tenantId_paymentNo_key" ON "DoctorServicePayment"("tenantId", "paymentNo");

-- AddForeignKey
ALTER TABLE "DoctorContract" ADD CONSTRAINT "DoctorContract_tenantId_createdById_fkey" FOREIGN KEY ("tenantId", "createdById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorContract" ADD CONSTRAINT "DoctorContract_tenantId_approvedById_fkey" FOREIGN KEY ("tenantId", "approvedById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorContract" ADD CONSTRAINT "DoctorContract_tenantId_terminatedById_fkey" FOREIGN KEY ("tenantId", "terminatedById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorServicePayment" ADD CONSTRAINT "DoctorServicePayment_tenantId_createdById_fkey" FOREIGN KEY ("tenantId", "createdById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorServicePayment" ADD CONSTRAINT "DoctorServicePayment_tenantId_approvedById_fkey" FOREIGN KEY ("tenantId", "approvedById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorServicePayment" ADD CONSTRAINT "DoctorServicePayment_tenantId_paidById_fkey" FOREIGN KEY ("tenantId", "paidById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A contract's fee is a positive fixed amount per month, session or deliverable; its dates are in order; it is
-- active only once a second person approved it, and it ends only with a recorded termination.
ALTER TABLE "DoctorContract"
  ADD CONSTRAINT "DoctorContract_fee_check" CHECK ("fixedFeeAmount" > 0),
  ADD CONSTRAINT "DoctorContract_dates_check" CHECK ("endDate" IS NULL OR "endDate" >= "startDate"),
  ADD CONSTRAINT "DoctorContract_approval_check" CHECK ((("status" = 'DRAFT') = ("approvedAt" IS NULL)) AND (("approvedAt" IS NULL) = ("approvedById" IS NULL))),
  ADD CONSTRAINT "DoctorContract_termination_check" CHECK (
    (("status" = 'TERMINATED') = ("terminatedAt" IS NOT NULL))
    AND (("terminatedAt" IS NULL) = ("terminatedById" IS NULL))
    AND ("terminatedAt" IS NULL OR "terminationReason" IS NOT NULL)
  ),
  ADD CONSTRAINT "DoctorContract_two_person_check" CHECK ("approvedById" IS NULL OR "approvedById" <> "createdById");

-- A payment for documented services: a positive amount, a real service period, decided by someone other than the
-- person who recorded it, and paid only by a traceable method with its reference.
ALTER TABLE "DoctorServicePayment"
  ADD CONSTRAINT "DoctorServicePayment_amount_check" CHECK ("amount" > 0 AND "units" >= 1),
  ADD CONSTRAINT "DoctorServicePayment_period_check" CHECK ("servicePeriodEnd" >= "servicePeriodStart"),
  ADD CONSTRAINT "DoctorServicePayment_decision_check" CHECK (
    (("status" IN ('DRAFT', 'SUBMITTED')) = ("approvedAt" IS NULL))
    AND (("approvedAt" IS NULL) = ("approvedById" IS NULL))
    AND ("status" <> 'REJECTED' OR "rejectionReason" IS NOT NULL)
  ),
  ADD CONSTRAINT "DoctorServicePayment_paid_check" CHECK (
    (("status" = 'PAID') = ("paidAt" IS NOT NULL))
    AND ("paidAt" IS NULL OR ("paidById" IS NOT NULL AND "paymentReference" IS NOT NULL AND "paymentMethod" IN ('BANK_TRANSFER', 'INSTAPAY', 'MOBILE_WALLET')))
  ),
  ADD CONSTRAINT "DoctorServicePayment_two_person_check" CHECK ("approvedById" IS NULL OR "approvedById" <> "createdById");

-- The same invoice from the doctor is never recorded twice on a contract (a rejected one may be entered again).
CREATE UNIQUE INDEX "DoctorServicePayment_invoice_once" ON "DoctorServicePayment" ("tenantId", "contractId", lower("supplierInvoiceNo")) WHERE "status" <> 'REJECTED';
