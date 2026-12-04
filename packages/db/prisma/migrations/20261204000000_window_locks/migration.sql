-- Window locks (2026-12-04, docs/decisions.md "Window locks"): a lock the customer can draw down
-- from `window_start` until maturity, any number of times, at the locked rate.
--
-- quote.window_start: when drawdowns may start; null on a regular quote. quote stays
-- append-only (the column is written once, with the row).
--
-- lock (the indexer's mirror): the amounts keep mirroring the chain's getLock, which for a window
-- lock is the remainder after drawdowns, so reconciliation compares like with like. `kind`
-- tells the two lock managers apart; `drawn_usdc` and `drawdowns` add up the drawdowns, so the
-- original notional is usdc_notional + drawn_usdc.
--
-- lock_drawdown: one row per LockDrawdown event, append-only like chain_event (insert and read
-- only for certa_app, and the triggers refuse UPDATE, DELETE and TRUNCATE).

-- AlterTable
ALTER TABLE "quote" ADD COLUMN     "window_start" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "lock" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'standard',
ADD COLUMN     "window_start" TIMESTAMPTZ(3),
ADD COLUMN     "drawn_usdc" DECIMAL(78,0) NOT NULL DEFAULT 0,
ADD COLUMN     "drawdowns" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "lock_drawdown" (
    "id" UUID NOT NULL,
    "chain_id" INTEGER NOT NULL,
    "lock_id" UUID NOT NULL,
    "onchain_id" DECIMAL(78,0) NOT NULL,
    "seq" INTEGER NOT NULL,
    "usdc_amount" DECIMAL(78,0) NOT NULL,
    "deliver_amount" DECIMAL(78,0) NOT NULL,
    "receive_amount" DECIMAL(78,0) NOT NULL,
    "deposit_released" DECIMAL(78,0) NOT NULL,
    "reserve_after" DECIMAL(78,0) NOT NULL,
    "tx_hash" TEXT NOT NULL,
    "log_index" INTEGER NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lock_drawdown_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "lock_drawdown_chain_id_tx_hash_log_index_key" ON "lock_drawdown"("chain_id", "tx_hash", "log_index");

-- CreateIndex
CREATE INDEX "lock_drawdown_lock_id_seq_idx" ON "lock_drawdown"("lock_id", "seq");

-- AddForeignKey
ALTER TABLE "lock_drawdown" ADD CONSTRAINT "lock_drawdown_lock_id_fkey" FOREIGN KEY ("lock_id") REFERENCES "lock"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only.
CREATE TRIGGER lock_drawdown_no_update_delete
  BEFORE UPDATE OR DELETE ON lock_drawdown
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_change();
CREATE TRIGGER lock_drawdown_no_truncate
  BEFORE TRUNCATE ON lock_drawdown
  FOR EACH STATEMENT EXECUTE FUNCTION certa_forbid_change();
REVOKE UPDATE ON "lock_drawdown" FROM certa_app;
