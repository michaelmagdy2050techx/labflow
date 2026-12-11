-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "cashSessionId" UUID,
ADD COLUMN     "paidById" UUID,
ADD COLUMN     "paymentMethod" "PaymentMethod",
ADD COLUMN     "paymentReference" TEXT,
ADD COLUMN     "rejectionReason" TEXT;

-- CreateIndex
CREATE INDEX "Expense_tenantId_branchId_status_incurredOn_idx" ON "Expense"("tenantId", "branchId", "status", "incurredOn");

-- CreateIndex
CREATE INDEX "Expense_tenantId_supplierId_idx" ON "Expense"("tenantId", "supplierId");

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_tenantId_createdById_fkey" FOREIGN KEY ("tenantId", "createdById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_tenantId_approvedById_fkey" FOREIGN KEY ("tenantId", "approvedById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_tenantId_paidById_fkey" FOREIGN KEY ("tenantId", "paidById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_tenantId_cashSessionId_fkey" FOREIGN KEY ("tenantId", "cashSessionId") REFERENCES "CashSession"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integrity beyond foreign keys
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_paid_has_method" CHECK ("status" <> 'PAID' OR ("paidAt" IS NOT NULL AND "paymentMethod" IS NOT NULL AND "paidById" IS NOT NULL));
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_cash_only_in_drawer" CHECK ("cashSessionId" IS NULL OR "paymentMethod" = 'CASH');
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_size_positive" CHECK ("sizeBytes" > 0);
