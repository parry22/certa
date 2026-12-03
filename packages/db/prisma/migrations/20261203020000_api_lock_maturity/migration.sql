-- api_lock carries the quote's maturity and USDC notional, for lock filters, limits and the
-- keeper's maturity jobs without a join. The table is new in this release and still empty.
-- The indexer links LockCreated to its quote by nonce.
-- AlterTable
ALTER TABLE "api_lock" ADD COLUMN     "maturity" TIMESTAMPTZ(3) NOT NULL,
ADD COLUMN     "usdc_notional" DECIMAL(78,0) NOT NULL;

-- CreateIndex
CREATE INDEX "api_lock_status_maturity_idx" ON "api_lock"("status", "maturity");

CREATE INDEX "quote_nonce_idx" ON "quote"("nonce");
