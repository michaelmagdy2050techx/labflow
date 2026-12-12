-- Patient portal sign-in links the lab's records that carry the verified email: look them up by lower(email).
CREATE INDEX "Patient_tenantId_lower_email_idx" ON "Patient" ("tenantId", lower("email")) WHERE "email" IS NOT NULL;
