-- The webhook delivery log and a lock's confirmation time (testnet success metrics).
--
-- webhook_delivery_attempt: one row per HTTP attempt of a delivery (outcome, the receiver's
-- status, the error, when it started and ended), written by the delivery worker after each send
-- and read by GET /v1/webhooks/{id}/deliveries and GET /v1/events/{id}/deliveries. Append-only:
-- certa_app inserts and reads; UPDATE, which the default privileges from
-- 20261203000000_app_role would give, is revoked. No DELETE.
--
-- api_lock.confirmed_at: when the chain confirmed the lock (LockCreated's block time), set by the
-- API from the receipt of a managed lock it sent, or by the indexer, whichever comes first.
-- Nullable: older locks and pending ones have none. certa_app's UPDATE on api_lock covers it.

-- AlterTable
ALTER TABLE "api_lock" ADD COLUMN     "confirmed_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "webhook_delivery_attempt" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "http_status" INTEGER,
    "error" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3) NOT NULL,
    "duration_ms" INTEGER NOT NULL,

    CONSTRAINT "webhook_delivery_attempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "webhook_delivery_endpoint_id_created_at_idx" ON "webhook_delivery"("endpoint_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_delivery_attempt_delivery_id_attempt_key" ON "webhook_delivery_attempt"("delivery_id", "attempt");

-- Grants
GRANT SELECT, INSERT ON "webhook_delivery_attempt" TO certa_app;
REVOKE UPDATE ON "webhook_delivery_attempt" FROM certa_app;
