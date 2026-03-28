-- AlterTable
ALTER TABLE "devices"
ADD COLUMN "pending_config_version" INTEGER,
ADD COLUMN "pending_config_pushed_at" TIMESTAMP(3);
