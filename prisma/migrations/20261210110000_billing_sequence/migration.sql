-- Platform-wide subscription invoice numbering (LF-<year>-<seq>); gap-free is not required, uniqueness is.
CREATE SEQUENCE subscription_invoice_seq START 1;
GRANT USAGE, SELECT ON SEQUENCE subscription_invoice_seq TO labflow_platform;
