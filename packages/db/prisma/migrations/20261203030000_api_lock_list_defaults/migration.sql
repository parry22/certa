-- Empty lists, not NULL, for a new /v1 lock's sent transactions and maturity notices: the
-- keeper's conditional updates compare these lists, and NULL never compares equal.
ALTER TABLE "api_lock" ALTER COLUMN "submitted_txs" SET DEFAULT ARRAY[]::TEXT[],
ALTER COLUMN "maturing_sent" SET DEFAULT ARRAY[]::TEXT[];

UPDATE "api_lock" SET "submitted_txs" = ARRAY[]::TEXT[] WHERE "submitted_txs" IS NULL;
UPDATE "api_lock" SET "maturing_sent" = ARRAY[]::TEXT[] WHERE "maturing_sent" IS NULL;
