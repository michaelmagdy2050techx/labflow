-- AlterTable
ALTER TABLE "CashSession" ADD COLUMN     "reconciledAt" TIMESTAMP(3),
ADD COLUMN     "reviewNote" TEXT;

-- AddForeignKey
ALTER TABLE "CashSession" ADD CONSTRAINT "CashSession_tenantId_reconciledById_fkey" FOREIGN KEY ("tenantId", "reconciledById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
