-- CreateTable
CREATE TABLE "chain_event" (
    "id" UUID NOT NULL,
    "chain_id" INTEGER NOT NULL,
    "block_number" BIGINT NOT NULL,
    "tx_hash" TEXT NOT NULL,
    "log_index" INTEGER NOT NULL,
    "contract" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "args" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chain_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "indexer_cursor" (
    "id" TEXT NOT NULL,
    "chain_id" INTEGER NOT NULL,
    "block_number" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "indexer_cursor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lock" (
    "id" UUID NOT NULL,
    "chain_id" INTEGER NOT NULL,
    "onchain_id" DECIMAL(78,0) NOT NULL,
    "customer" TEXT NOT NULL,
    "receiver" TEXT NOT NULL,
    "pair" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "usdc_notional" DECIMAL(78,0) NOT NULL,
    "deliver_amount" DECIMAL(78,0) NOT NULL,
    "receive_amount" DECIMAL(78,0) NOT NULL,
    "rate" DECIMAL(78,0) NOT NULL,
    "deposit" DECIMAL(78,0) NOT NULL,
    "reserve" DECIMAL(78,0) NOT NULL,
    "fee" DECIMAL(78,0) NOT NULL,
    "partner_markup" DECIMAL(78,0) NOT NULL,
    "partner_id" TEXT NOT NULL,
    "opened_at" TIMESTAMPTZ(3) NOT NULL,
    "maturity" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "create_tx" TEXT NOT NULL,
    "close_tx" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hedge_order" (
    "id" UUID NOT NULL,
    "venue" TEXT NOT NULL,
    "venue_order_id" TEXT,
    "pair" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "size" DECIMAL(78,0) NOT NULL,
    "limit_rate" DECIMAL(78,0),
    "filled" DECIMAL(78,0) NOT NULL,
    "avg_rate" DECIMAL(78,0),
    "fee" DECIMAL(78,0) NOT NULL,
    "status" TEXT NOT NULL,
    "reason" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "hedge_order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hedge_fill" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "venue" TEXT NOT NULL,
    "pair" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "size" DECIMAL(78,0) NOT NULL,
    "rate" DECIMAL(78,0) NOT NULL,
    "fee" DECIMAL(78,0) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hedge_fill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hedge_position" (
    "id" UUID NOT NULL,
    "venue" TEXT NOT NULL,
    "pair" TEXT NOT NULL,
    "size_minor" DECIMAL(78,0) NOT NULL,
    "entry_rate" DECIMAL(78,0),
    "margin" DECIMAL(78,0) NOT NULL,
    "equity" DECIMAL(78,0) NOT NULL,
    "funding_paid" DECIMAL(78,0) NOT NULL,
    "taken_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hedge_position_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "funding_payment" (
    "id" UUID NOT NULL,
    "venue" TEXT NOT NULL,
    "pair" TEXT NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,
    "paid_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "funding_payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "margin_transfer" (
    "id" UUID NOT NULL,
    "venue" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "margin_transfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entry" (
    "id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "lock_key" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "risk_event" (
    "id" UUID NOT NULL,
    "rule" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "threshold" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "details" JSONB,
    "opened_at" TIMESTAMPTZ(3) NOT NULL,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "risk_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_run" (
    "id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3) NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "mismatches" JSONB NOT NULL,
    "reviewed_by" TEXT,
    "review_reason" TEXT,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reconciliation_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "chain_event_chain_id_block_number_idx" ON "chain_event"("chain_id", "block_number");

-- CreateIndex
CREATE UNIQUE INDEX "chain_event_chain_id_tx_hash_log_index_key" ON "chain_event"("chain_id", "tx_hash", "log_index");

-- CreateIndex
CREATE INDEX "lock_status_pair_idx" ON "lock"("status", "pair");

-- CreateIndex
CREATE UNIQUE INDEX "lock_chain_id_onchain_id_key" ON "lock"("chain_id", "onchain_id");

-- CreateIndex
CREATE INDEX "hedge_order_venue_pair_created_at_idx" ON "hedge_order"("venue", "pair", "created_at");

-- CreateIndex
CREATE INDEX "hedge_fill_venue_pair_idx" ON "hedge_fill"("venue", "pair");

-- CreateIndex
CREATE INDEX "hedge_position_venue_pair_taken_at_idx" ON "hedge_position"("venue", "pair", "taken_at");

-- CreateIndex
CREATE INDEX "funding_payment_venue_paid_at_idx" ON "funding_payment"("venue", "paid_at");

-- CreateIndex
CREATE INDEX "margin_transfer_venue_created_at_idx" ON "margin_transfer"("venue", "created_at");

-- CreateIndex
CREATE INDEX "ledger_entry_lock_key_idx" ON "ledger_entry"("lock_key");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_entry_day_lock_key_type_key" ON "ledger_entry"("day", "lock_key", "type");

-- CreateIndex
CREATE INDEX "risk_event_status_rule_idx" ON "risk_event"("status", "rule");

-- CreateIndex
CREATE INDEX "reconciliation_run_ok_reviewed_at_idx" ON "reconciliation_run"("ok", "reviewed_at");

-- Financial records that are never changed or removed (same rule as audit_log).
CREATE TRIGGER chain_event_no_update_delete
  BEFORE UPDATE OR DELETE ON chain_event
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_change();
CREATE TRIGGER chain_event_no_truncate
  BEFORE TRUNCATE ON chain_event
  FOR EACH STATEMENT EXECUTE FUNCTION certa_forbid_change();

CREATE TRIGGER hedge_fill_no_update_delete
  BEFORE UPDATE OR DELETE ON hedge_fill
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_change();
CREATE TRIGGER hedge_fill_no_truncate
  BEFORE TRUNCATE ON hedge_fill
  FOR EACH STATEMENT EXECUTE FUNCTION certa_forbid_change();

CREATE TRIGGER hedge_position_no_update_delete
  BEFORE UPDATE OR DELETE ON hedge_position
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_change();
CREATE TRIGGER hedge_position_no_truncate
  BEFORE TRUNCATE ON hedge_position
  FOR EACH STATEMENT EXECUTE FUNCTION certa_forbid_change();

CREATE TRIGGER funding_payment_no_update_delete
  BEFORE UPDATE OR DELETE ON funding_payment
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_change();
CREATE TRIGGER funding_payment_no_truncate
  BEFORE TRUNCATE ON funding_payment
  FOR EACH STATEMENT EXECUTE FUNCTION certa_forbid_change();

CREATE TRIGGER margin_transfer_no_update_delete
  BEFORE UPDATE OR DELETE ON margin_transfer
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_change();
CREATE TRIGGER margin_transfer_no_truncate
  BEFORE TRUNCATE ON margin_transfer
  FOR EACH STATEMENT EXECUTE FUNCTION certa_forbid_change();

CREATE TRIGGER ledger_entry_no_update_delete
  BEFORE UPDATE OR DELETE ON ledger_entry
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_change();
CREATE TRIGGER ledger_entry_no_truncate
  BEFORE TRUNCATE ON ledger_entry
  FOR EACH STATEMENT EXECUTE FUNCTION certa_forbid_change();

-- Mutable rows (lock mirror, orders, risk events, reconciliation runs) are never deleted.
CREATE OR REPLACE FUNCTION certa_forbid_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER lock_no_delete BEFORE DELETE ON lock
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_delete();
CREATE TRIGGER hedge_order_no_delete BEFORE DELETE ON hedge_order
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_delete();
CREATE TRIGGER risk_event_no_delete BEFORE DELETE ON risk_event
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_delete();
CREATE TRIGGER reconciliation_run_no_delete BEFORE DELETE ON reconciliation_run
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_delete();
