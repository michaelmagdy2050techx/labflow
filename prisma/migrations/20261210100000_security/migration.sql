-- =============================================================================
-- LabFlow security layer (see docs/03 §7 and docs/04 §7)
--   * privileges for labflow_app (tenant requests) and labflow_platform (platform modules/jobs)
--   * Row Level Security on every table that carries "tenantId"
--   * append-only tables, integrity CHECKs, one primary domain per tenant
-- Roles are created by deploy/db/init-roles.sql before migrations run.
-- =============================================================================

-- Current tenant for this transaction. NULL when unset -> policies match no rows (fail closed).
-- NULLIF: after a transaction-local set_config ends, the setting reads as '' rather than NULL.
CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

GRANT USAGE ON SCHEMA public TO labflow_app, labflow_platform;
GRANT EXECUTE ON FUNCTION app_current_tenant() TO labflow_app, labflow_platform;

-- Platform role: full DML on everything; it has BYPASSRLS and is only used by platform modules.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO labflow_platform;

-- Shared read-only catalogs the tenant side needs (no tenant data in them).
GRANT SELECT ON "SubscriptionPlan", "PlanPrice", "Feature", "PlanEntitlement", "Permission" TO labflow_app;

-- Platform-only tables: no grant to labflow_app at all.
--   PlatformUser, PlatformSetting, PlatformIntegration, PlatformAuditLog, _prisma_migrations

-- The tenant row itself: a tenant may read only its own record.
ALTER TABLE "Tenant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Tenant" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Tenant" USING ("id" = app_current_tenant());
GRANT SELECT ON "Tenant" TO labflow_app;

-- Every table with a "tenantId" column gets RLS. Platform-managed tables are read-only for the app.
DO $$
DECLARE
  t text;
  read_only text[] := ARRAY[
    'TenantDomain', 'Subscription', 'SubscriptionInvoice', 'SubscriptionPayment',
    'TenantEntitlementOverride', 'ImpersonationSession'
  ];
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' AND tb.table_type = 'BASE TABLE'
    ORDER BY c.table_name
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF t = 'LegalDocument' THEN
      -- platform documents (tenantId NULL) are readable by every tenant, writable by none
      EXECUTE format('CREATE POLICY tenant_read ON %I FOR SELECT USING ("tenantId" IS NULL OR "tenantId" = app_current_tenant())', t);
      EXECUTE format('CREATE POLICY tenant_write ON %I FOR ALL USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant())', t);
    ELSE
      EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant())', t);
    END IF;
    IF t = ANY (read_only) THEN
      EXECUTE format('GRANT SELECT ON %I TO labflow_app', t);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO labflow_app', t);
    END IF;
  END LOOP;
END $$;

-- Append-only tables. Purge jobs (retention / tenant deletion) set app.allow_purge = 'on' in their transaction.
CREATE OR REPLACE FUNCTION app_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.allow_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['AuditLog', 'PlatformAuditLog', 'ResultVersion', 'SpecimenEvent',
                           'HomeVisitEvent', 'InventoryMovement', 'PatientConsent', 'PriceHistory']
  LOOP
    EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION app_forbid_mutation()', t);
  END LOOP;
END $$;

-- Integrity rules Prisma cannot express.
ALTER TABLE "OrderItem" ADD CONSTRAINT order_item_test_xor_package CHECK (("testId" IS NULL) <> ("packageId" IS NULL));
ALTER TABLE "PriceHistory" ADD CONSTRAINT price_history_test_xor_package CHECK (("testId" IS NULL) <> ("packageId" IS NULL));
ALTER TABLE "PlanPrice" ADD CONSTRAINT plan_price_non_negative CHECK ("amount" >= 0);
ALTER TABLE "SubscriptionInvoice" ADD CONSTRAINT subscription_invoice_amounts CHECK ("subtotal" >= 0 AND "taxTotal" >= 0 AND "total" >= 0 AND "amountPaid" >= 0);
ALTER TABLE "SubscriptionPayment" ADD CONSTRAINT subscription_payment_positive CHECK ("amount" > 0);
CREATE UNIQUE INDEX tenant_domain_one_primary ON "TenantDomain" ("tenantId") WHERE "isPrimary";
