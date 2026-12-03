-- A partner's or treasury's own label on a /v1 lock (POST /v1/locks `reference`, for example
-- "Payroll Jan 2027"), returned on the Lock and filtered with GET /v1/locks?reference=. Stored
-- here only, never on-chain. Nullable: locks made before this release have none.
--
-- Grants unchanged: certa_app's table-level SELECT, INSERT, UPDATE on api_lock covers the new
-- column.

-- AlterTable
ALTER TABLE "api_lock" ADD COLUMN     "reference" TEXT;

-- CreateIndex
CREATE INDEX "api_lock_organisation_id_reference_idx" ON "api_lock"("organisation_id", "reference");
