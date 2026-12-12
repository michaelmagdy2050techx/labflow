-- Online booking: what the patient asked for and the quote they saw.
ALTER TABLE "Appointment" ADD COLUMN "quotedTotal" DECIMAL(14,2),
ADD COLUMN "requestedItems" JSONB;
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_quotedTotal_check" CHECK ("quotedTotal" IS NULL OR "quotedTotal" >= 0);

-- Patient accounts sign in by email: one account per email per lab, stored lower-case.
CREATE UNIQUE INDEX "PatientAccount_tenantId_email_key" ON "PatientAccount"("tenantId", "email");
ALTER TABLE "PatientAccount" ADD CONSTRAINT "PatientAccount_email_lower_check" CHECK ("email" IS NULL OR "email" = lower("email"));
