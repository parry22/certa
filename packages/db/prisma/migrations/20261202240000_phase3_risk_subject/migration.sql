-- Risk events name what they are about (a pair, venue, feed or run), not a metric.
ALTER TABLE "risk_event" RENAME COLUMN "metric" TO "subject";
DROP INDEX IF EXISTS "risk_event_status_rule_idx";
CREATE INDEX "risk_event_status_rule_subject_idx" ON "risk_event"("status", "rule", "subject");

-- Reconciliation runs record what was compared and the risk event a mismatch opened.
ALTER TABLE "reconciliation_run" ADD COLUMN "checked" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "reconciliation_run" ALTER COLUMN "checked" DROP DEFAULT;
ALTER TABLE "reconciliation_run" ADD COLUMN "risk_event_id" UUID;
