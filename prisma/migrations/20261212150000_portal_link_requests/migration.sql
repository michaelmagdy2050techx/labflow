-- CreateEnum
CREATE TYPE "PortalLinkStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "PortalLinkRequest" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "status" "PortalLinkStatus" NOT NULL DEFAULT 'PENDING',
    "relation" "FamilyRelation",
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PortalLinkRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PortalLinkRequest_tenantId_status_createdAt_idx" ON "PortalLinkRequest"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PortalLinkRequest_tenantId_id_key" ON "PortalLinkRequest"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PortalLinkRequest_tenantId_accountId_patientId_key" ON "PortalLinkRequest"("tenantId", "accountId", "patientId");

-- AddForeignKey
ALTER TABLE "PortalLinkRequest" ADD CONSTRAINT "PortalLinkRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortalLinkRequest" ADD CONSTRAINT "PortalLinkRequest_tenantId_accountId_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "PatientAccount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortalLinkRequest" ADD CONSTRAINT "PortalLinkRequest_tenantId_patientId_fkey" FOREIGN KEY ("tenantId", "patientId") REFERENCES "Patient"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortalLinkRequest" ADD CONSTRAINT "PortalLinkRequest_tenantId_decidedById_fkey" FOREIGN KEY ("tenantId", "decidedById") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Decided rows carry a decision time; an approved one carries the relation staff chose.
ALTER TABLE "PortalLinkRequest" ADD CONSTRAINT "PortalLinkRequest_decision_check"
  CHECK ((("status" = 'PENDING') = ("decidedAt" IS NULL)) AND ("status" <> 'APPROVED' OR "relation" IS NOT NULL));

-- Same isolation as every tenant table (see 20261210100000_security).
ALTER TABLE "PortalLinkRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortalLinkRequest" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PortalLinkRequest" USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON "PortalLinkRequest" TO labflow_app;
