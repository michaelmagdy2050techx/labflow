-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "purchaseOrderId" UUID;

-- AlterTable
ALTER TABLE "PurchaseOrder" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "cancelledById" UUID,
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "receivedAt" TIMESTAMP(3),
ADD COLUMN     "submittedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "Expense_tenantId_purchaseOrderId_key" ON "Expense"("tenantId", "purchaseOrderId");

-- CreateIndex
CREATE INDEX "PurchaseOrder_tenantId_status_idx" ON "PurchaseOrder"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_tenantId_branchId_name_key" ON "Warehouse"("tenantId", "branchId", "name");

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_tenantId_purchaseOrderId_fkey" FOREIGN KEY ("tenantId", "purchaseOrderId") REFERENCES "PurchaseOrder"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_tenantId_createdById_fkey" FOREIGN KEY ("tenantId", "createdById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_tenantId_approvedById_fkey" FOREIGN KEY ("tenantId", "approvedById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_tenantId_cancelledById_fkey" FOREIGN KEY ("tenantId", "cancelledById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Integrity beyond foreign keys: stock never goes negative and every movement moves something.
ALTER TABLE "InventoryBatch" ADD CONSTRAINT "InventoryBatch_qty_nonnegative" CHECK ("quantityOnHand" >= 0);
ALTER TABLE "InventoryBatch" ADD CONSTRAINT "InventoryBatch_cost_nonnegative" CHECK ("unitCost" IS NULL OR "unitCost" >= 0);
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_qty_positive" CHECK ("quantity" > 0);
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_levels_nonnegative" CHECK ("minStockLevel" >= 0 AND ("reorderQuantity" IS NULL OR "reorderQuantity" > 0));
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_qty_valid" CHECK ("quantityOrdered" > 0 AND "quantityReceived" >= 0 AND "quantityReceived" <= "quantityOrdered" AND "unitCost" >= 0);
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_total_nonnegative" CHECK ("total" >= 0);
