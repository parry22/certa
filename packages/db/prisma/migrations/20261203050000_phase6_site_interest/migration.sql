-- Phase 6 waitlists and demo requests (decision W8): what the website and apps send to
-- POST /v1/site/interest. Nothing about the sender's address is stored.
--
-- certa_app inserts and reads these rows; nothing edits or deletes one, so UPDATE (which the
-- default privileges from 20261203000000_app_role would give) is revoked.

-- CreateTable
CREATE TABLE "site_interest" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "company" TEXT,
    "volume" TEXT,
    "message" TEXT,
    "locale" TEXT,
    "source" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_interest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "site_interest_created_at_id_idx" ON "site_interest"("created_at", "id");

-- CreateIndex
CREATE INDEX "site_interest_kind_created_at_id_idx" ON "site_interest"("kind", "created_at", "id");


-- Grants
GRANT SELECT, INSERT ON "site_interest" TO certa_app;
REVOKE UPDATE ON "site_interest" FROM certa_app;
