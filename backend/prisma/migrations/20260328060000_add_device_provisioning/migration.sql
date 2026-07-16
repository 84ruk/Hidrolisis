-- AlterTable: add provisioning code fields to Device
ALTER TABLE "devices" ADD COLUMN "provisioning_code_hash"       TEXT;
ALTER TABLE "devices" ADD COLUMN "provisioning_code_expires_at" TIMESTAMP(3);
