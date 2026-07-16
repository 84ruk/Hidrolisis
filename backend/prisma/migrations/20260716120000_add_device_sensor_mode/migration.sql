-- AlterTable
ALTER TABLE "device_configs" ADD COLUMN "sensor_mode" TEXT NOT NULL DEFAULT 'REQUIRED';
ALTER TABLE "device_configs" ADD COLUMN "precheck_ticks" INTEGER NOT NULL DEFAULT 3;
