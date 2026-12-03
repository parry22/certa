-- The risk monitor's daily P&L baseline (PnlTracker), so a restart keeps the day's figure
-- and a restart across midnight starts the new day from the stored close of the day before.
--
-- certa_app inserts a day's start once (the unique key stops a second process writing it) and
-- then only updates the close columns: UPDATE on the start columns, which the default
-- privileges from 20261203000000_app_role would give, is revoked. No DELETE.

-- CreateTable
CREATE TABLE "pnl_day" (
    "id" UUID NOT NULL,
    "chain_id" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "basis" TEXT NOT NULL,
    "start_locks_value" DECIMAL(78,0) NOT NULL,
    "start_marks" JSONB NOT NULL,
    "start_venue_trading" DECIMAL(78,0) NOT NULL,
    "start_venue_fees" DECIMAL(78,0) NOT NULL,
    "start_venue_funding" DECIMAL(78,0) NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,
    "close_at" TIMESTAMPTZ(3),
    "close_marks" JSONB,
    "close_venue_trading" DECIMAL(78,0),
    "close_venue_fees" DECIMAL(78,0),
    "close_venue_funding" DECIMAL(78,0),
    "close_fees" DECIMAL(78,0),
    "close_fee_locks" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pnl_day_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pnl_day_chain_id_day_key" ON "pnl_day"("chain_id", "day");


-- Grants
GRANT SELECT, INSERT ON "pnl_day" TO certa_app;
REVOKE UPDATE ON "pnl_day" FROM certa_app;
GRANT UPDATE ("close_at", "close_marks", "close_venue_trading", "close_venue_fees",
  "close_venue_funding", "close_fees", "close_fee_locks") ON "pnl_day" TO certa_app;
