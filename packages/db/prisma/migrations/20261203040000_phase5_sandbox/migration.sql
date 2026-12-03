-- Phase 5 developer sandbox: customer tokens for the Lock button widget, per-organisation
-- sandbox scenarios, and the testnet faucet's grants. The default privileges from
-- 20261203000000_app_role give certa_app SELECT, INSERT and UPDATE on these tables.


-- CreateTable
CREATE TABLE "customer_token" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "mode" TEXT NOT NULL,
    "customer_id" UUID NOT NULL,
    "hash" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_token_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sandbox_scenario" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "bps" INTEGER NOT NULL DEFAULT 0,
    "quote_id" UUID,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sandbox_scenario_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sandbox_faucet_grant" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "wallet" TEXT NOT NULL,
    "usdc" DECIMAL(78,0) NOT NULL,
    "eurc" DECIMAL(78,0) NOT NULL,
    "txs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sandbox_faucet_grant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "customer_token_hash_key" ON "customer_token"("hash");

-- CreateIndex
CREATE INDEX "customer_token_organisation_id_customer_id_idx" ON "customer_token"("organisation_id", "customer_id");

-- CreateIndex
CREATE INDEX "sandbox_scenario_organisation_id_expires_at_idx" ON "sandbox_scenario"("organisation_id", "expires_at");

-- CreateIndex
CREATE INDEX "sandbox_scenario_quote_id_idx" ON "sandbox_scenario"("quote_id");

-- CreateIndex
CREATE INDEX "sandbox_faucet_grant_organisation_id_created_at_idx" ON "sandbox_faucet_grant"("organisation_id", "created_at");
