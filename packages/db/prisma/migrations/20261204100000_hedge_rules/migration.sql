-- Hedge rules (2026-12-04): a standing instruction to hedge part of a recurring payment
-- (hedge_rule), and one row per payment date it hedged (hedge_rule_run). The unique
-- (rule_id, slot_at) index is what makes a slot run once, however many keepers race for it.
--
-- Grants: the default privileges from 20261203000000_app_role give certa_app SELECT, INSERT
-- and UPDATE on both tables. Neither is append-only: a run moves from running to its outcome,
-- and a rule is paused, resumed and archived (never deleted).

-- CreateTable
CREATE TABLE "hedge_rule" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "mode" TEXT NOT NULL,
    "customer_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "pair" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "amount" DECIMAL(78,0) NOT NULL,
    "amount_currency" TEXT NOT NULL,
    "hedge_bps" INTEGER NOT NULL,
    "cadence" TEXT NOT NULL,
    "day_of_month" INTEGER,
    "day_of_week" INTEGER,
    "hour_utc" INTEGER NOT NULL DEFAULT 9,
    "every_minutes" INTEGER,
    "tenor_seconds" INTEGER NOT NULL,
    "execution" TEXT NOT NULL,
    "max_per_run_usdc" DECIMAL(78,0),
    "status" TEXT NOT NULL,
    "next_slot_at" TIMESTAMPTZ(3) NOT NULL,
    "next_fire_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "hedge_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hedge_rule_run" (
    "id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "mode" TEXT NOT NULL,
    "slot_at" TIMESTAMPTZ(3) NOT NULL,
    "scheduled_at" TIMESTAMPTZ(3) NOT NULL,
    "fired_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3),
    "trigger" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "target_amount" DECIMAL(78,0) NOT NULL,
    "usdc_notional" DECIMAL(78,0),
    "capped" BOOLEAN NOT NULL DEFAULT false,
    "quote_id" UUID,
    "lock_id" UUID,
    "error_code" TEXT,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "hedge_rule_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hedge_rule_status_next_fire_at_idx" ON "hedge_rule"("status", "next_fire_at");

-- CreateIndex
CREATE INDEX "hedge_rule_organisation_id_created_at_idx" ON "hedge_rule"("organisation_id", "created_at");

-- CreateIndex
CREATE INDEX "hedge_rule_run_rule_id_created_at_idx" ON "hedge_rule_run"("rule_id", "created_at");

-- CreateIndex
CREATE INDEX "hedge_rule_run_outcome_fired_at_idx" ON "hedge_rule_run"("outcome", "fired_at");

-- CreateIndex
CREATE UNIQUE INDEX "hedge_rule_run_rule_id_slot_at_key" ON "hedge_rule_run"("rule_id", "slot_at");
