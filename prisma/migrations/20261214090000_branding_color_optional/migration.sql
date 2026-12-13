-- A lab's colour is its own choice. Until now no lab could set one, so every row holds the old default:
-- clear it, and keep the column empty until the lab picks a colour (the app's own colour applies meanwhile).
ALTER TABLE "TenantBranding" ALTER COLUMN "primaryColor" DROP NOT NULL;
ALTER TABLE "TenantBranding" ALTER COLUMN "primaryColor" DROP DEFAULT;
UPDATE "TenantBranding" SET "primaryColor" = NULL WHERE "primaryColor" = '#1E5EFF';
ALTER TABLE "TenantBranding" ADD CONSTRAINT "TenantBranding_primaryColor_hex" CHECK ("primaryColor" IS NULL OR "primaryColor" ~ '^#[0-9a-f]{6}$');
ALTER TABLE "TenantBranding" ADD CONSTRAINT "TenantBranding_reportFooterAr_len" CHECK ("reportFooterAr" IS NULL OR char_length("reportFooterAr") <= 300);
