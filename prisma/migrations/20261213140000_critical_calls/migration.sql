-- Critical result call log and manager escalation.
CREATE TYPE "CriticalRecipient" AS ENUM ('DOCTOR', 'PATIENT', 'NURSE', 'OTHER');
CREATE TYPE "CriticalCallMethod" AS ENUM ('PHONE', 'IN_PERSON', 'OTHER');
CREATE TYPE "CriticalCallOutcome" AS ENUM ('REACHED', 'NO_ANSWER');

ALTER TABLE "Result" ADD COLUMN "criticalEscalatedAt" TIMESTAMP(3);

CREATE TABLE "CriticalCall" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "resultId" UUID NOT NULL,
    "resultVersion" INTEGER NOT NULL,
    "recipient" "CriticalRecipient" NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "method" "CriticalCallMethod" NOT NULL,
    "outcome" "CriticalCallOutcome" NOT NULL,
    "readBack" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "byId" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CriticalCall_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CriticalCall_tenantId_id_key" ON "CriticalCall"("tenantId", "id");
CREATE INDEX "CriticalCall_tenantId_resultId_at_idx" ON "CriticalCall"("tenantId", "resultId", "at");
ALTER TABLE "CriticalCall" ADD CONSTRAINT "CriticalCall_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CriticalCall" ADD CONSTRAINT "CriticalCall_tenantId_resultId_fkey" FOREIGN KEY ("tenantId", "resultId") REFERENCES "Result"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CriticalCall" ADD CONSTRAINT "CriticalCall_tenantId_byId_fkey" FOREIGN KEY ("tenantId", "byId") REFERENCES "User"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reaching someone means they repeated the value back.
ALTER TABLE "CriticalCall"
  ADD CONSTRAINT "CriticalCall_readback_check" CHECK ("outcome" <> 'REACHED' OR "readBack"),
  ADD CONSTRAINT "CriticalCall_name_check" CHECK (length(btrim("name")) >= 2);

ALTER TABLE "CriticalCall" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CriticalCall" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "CriticalCall" USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
-- the log is append-only for the app
GRANT SELECT, INSERT ON "CriticalCall" TO labflow_app;
