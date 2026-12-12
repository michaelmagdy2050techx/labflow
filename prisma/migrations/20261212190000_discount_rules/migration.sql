-- AlterTable
ALTER TABLE "Discount" DROP COLUMN "appliesToVisitFee",
DROP COLUMN "usedCount",
ADD COLUMN     "createdById" UUID,
ADD COLUMN     "maxAmount" DECIMAL(14,2),
ADD COLUMN     "oncePerPatient" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL,
ALTER COLUMN "nameEn" DROP NOT NULL,
ALTER COLUMN "validFrom" SET DATA TYPE DATE,
ALTER COLUMN "validTo" SET DATA TYPE DATE;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "discountCode" TEXT,
ADD COLUMN     "discountName" TEXT,
ADD COLUMN     "discountReason" TEXT;

-- CreateTable
CREATE TABLE "DiscountTarget" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "discountId" UUID NOT NULL,
    "testId" UUID,
    "packageId" UUID,

    CONSTRAINT "DiscountTarget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DiscountTarget_tenantId_discountId_idx" ON "DiscountTarget"("tenantId", "discountId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountTarget_discountId_testId_key" ON "DiscountTarget"("discountId", "testId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountTarget_discountId_packageId_key" ON "DiscountTarget"("discountId", "packageId");

-- CreateIndex
CREATE INDEX "Order_tenantId_discountId_idx" ON "Order"("tenantId", "discountId");

-- AddForeignKey
ALTER TABLE "DiscountTarget" ADD CONSTRAINT "DiscountTarget_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountTarget" ADD CONSTRAINT "DiscountTarget_tenantId_discountId_fkey" FOREIGN KEY ("tenantId", "discountId") REFERENCES "Discount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountTarget" ADD CONSTRAINT "DiscountTarget_tenantId_testId_fkey" FOREIGN KEY ("tenantId", "testId") REFERENCES "Test"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountTarget" ADD CONSTRAINT "DiscountTarget_tenantId_packageId_fkey" FOREIGN KEY ("tenantId", "packageId") REFERENCES "TestPackage"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Ready-made discounts: sane terms, codes stored upper-case, dates in order.
ALTER TABLE "Discount"
  ADD CONSTRAINT "Discount_value_check" CHECK ("value" > 0 AND ("type" <> 'PERCENT' OR "value" <= 100)),
  ADD CONSTRAINT "Discount_max_amount_check" CHECK ("maxAmount" IS NULL OR ("maxAmount" > 0 AND "type" = 'PERCENT')),
  ADD CONSTRAINT "Discount_min_subtotal_check" CHECK ("minSubtotal" IS NULL OR "minSubtotal" > 0),
  ADD CONSTRAINT "Discount_max_uses_check" CHECK ("maxUses" IS NULL OR "maxUses" >= 1),
  ADD CONSTRAINT "Discount_dates_check" CHECK ("validFrom" IS NULL OR "validTo" IS NULL OR "validTo" >= "validFrom"),
  ADD CONSTRAINT "Discount_code_check" CHECK ("code" IS NULL OR "code" ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'),
  ADD CONSTRAINT "Discount_name_check" CHECK (length(btrim("nameAr")) >= 2);

-- A target is either one test or one package.
ALTER TABLE "DiscountTarget"
  ADD CONSTRAINT "DiscountTarget_one_check" CHECK (("testId" IS NULL) <> ("packageId" IS NULL));

-- An order's discount is either manual (with its reason) or a ready-made one (with its name, and code if typed).
ALTER TABLE "Order"
  ADD CONSTRAINT "Order_discount_source_check" CHECK (
    ("discountReason" IS NULL OR "discountId" IS NULL)
    AND (("discountId" IS NULL) = ("discountName" IS NULL))
    AND ("discountCode" IS NULL OR "discountId" IS NOT NULL)
  );

ALTER TABLE "DiscountTarget" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DiscountTarget" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "DiscountTarget" USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON "DiscountTarget" TO labflow_app;
