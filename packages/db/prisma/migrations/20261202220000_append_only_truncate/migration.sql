-- quote and pricing_param_version blocked UPDATE and DELETE but not TRUNCATE; audit_log
-- blocks all three. Close the gap so every append-only table follows the same rule.
CREATE TRIGGER quote_no_truncate
  BEFORE TRUNCATE ON quote
  FOR EACH STATEMENT EXECUTE FUNCTION certa_forbid_change();

CREATE TRIGGER pricing_param_version_no_truncate
  BEFORE TRUNCATE ON pricing_param_version
  FOR EACH STATEMENT EXECUTE FUNCTION certa_forbid_change();
