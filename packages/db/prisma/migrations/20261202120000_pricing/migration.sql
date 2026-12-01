-- CreateTable
CREATE TABLE "quote" (
    "id" UUID NOT NULL,
    "api_key_hash" TEXT NOT NULL,
    "pair" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "customer" TEXT NOT NULL,
    "receiver" TEXT NOT NULL,
    "usdc_notional" DECIMAL(78,0) NOT NULL,
    "deliver_amount" DECIMAL(78,0) NOT NULL,
    "receive_amount" DECIMAL(78,0) NOT NULL,
    "rate" DECIMAL(78,0) NOT NULL,
    "fee" DECIMAL(78,0) NOT NULL,
    "partner_markup" DECIMAL(78,0) NOT NULL,
    "deposit" DECIMAL(78,0) NOT NULL,
    "maturity" TIMESTAMPTZ(3) NOT NULL,
    "expiry" TIMESTAMPTZ(3) NOT NULL,
    "nonce" DECIMAL(78,0) NOT NULL,
    "partner_id" TEXT NOT NULL,
    "components" JSONB NOT NULL,
    "params_version" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pricing_param_version" (
    "version" SERIAL NOT NULL,
    "params" JSONB NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pricing_param_version_pkey" PRIMARY KEY ("version")
);

-- CreateIndex
CREATE INDEX "quote_customer_idx" ON "quote"("customer");

-- CreateIndex
CREATE INDEX "quote_created_at_idx" ON "quote"("created_at");

-- Quotes and parameter versions are immutable records (same rule as audit_log).
CREATE TRIGGER quote_no_update_delete
  BEFORE UPDATE OR DELETE ON quote
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_change();

CREATE TRIGGER pricing_param_version_no_update_delete
  BEFORE UPDATE OR DELETE ON pricing_param_version
  FOR EACH ROW EXECUTE FUNCTION certa_forbid_change();
