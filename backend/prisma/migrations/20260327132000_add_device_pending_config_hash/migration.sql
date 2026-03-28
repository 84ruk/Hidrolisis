-- AlterTable
ALTER TABLE "devices"
ADD COLUMN "pending_config_hash" TEXT,
ADD COLUMN "pending_config_retry_count" INTEGER NOT NULL DEFAULT 0;
