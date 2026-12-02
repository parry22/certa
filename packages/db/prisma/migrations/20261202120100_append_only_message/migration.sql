-- The append-only trigger now serves several tables: name the table in the error.
CREATE OR REPLACE FUNCTION certa_forbid_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
