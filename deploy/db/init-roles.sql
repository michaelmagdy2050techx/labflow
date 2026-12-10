-- Run once per cluster as a superuser, e.g.:
--   psql -v owner_pw="'...'" -v app_pw="'...'" -v platform_pw="'...'" -v db=labflow -f deploy/db/init-roles.sql
-- labflow_owner    : owns the schema, runs migrations (DDL). Never used by the running app.
-- labflow_app      : tenant requests. Subject to Row Level Security (no BYPASSRLS).
-- labflow_platform : platform console and cross-tenant jobs. BYPASSRLS; used only by platform modules.

SELECT 'CREATE ROLE labflow_owner LOGIN CREATEDB' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'labflow_owner') \gexec
SELECT 'CREATE ROLE labflow_app LOGIN NOBYPASSRLS' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'labflow_app') \gexec
SELECT 'CREATE ROLE labflow_platform LOGIN BYPASSRLS' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'labflow_platform') \gexec

ALTER ROLE labflow_owner PASSWORD :owner_pw;
ALTER ROLE labflow_app PASSWORD :app_pw;
ALTER ROLE labflow_platform PASSWORD :platform_pw;

SELECT format('CREATE DATABASE %I OWNER labflow_owner', :'db') WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'db') \gexec
