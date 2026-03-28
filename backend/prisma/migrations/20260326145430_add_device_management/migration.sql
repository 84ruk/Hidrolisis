-- CreateEnum
CREATE TYPE "DeviceStatus" AS ENUM ('ONLINE', 'STALE', 'OFFLINE', 'UPDATING');

-- CreateTable
CREATE TABLE "devices" (
    "id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "label" TEXT,
    "mac_address" TEXT,
    "chip_id" TEXT,
    "status" "DeviceStatus" NOT NULL DEFAULT 'OFFLINE',
    "last_seen_at" TIMESTAMP(3),
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip_address" TEXT,
    "free_heap_bytes" INTEGER,
    "uptime_seconds" INTEGER,
    "firmware_version" TEXT,
    "applied_firmware_version" TEXT,
    "last_ota_at" TIMESTAMP(3),
    "ota_failure_count" INTEGER NOT NULL DEFAULT 0,
    "config_version" INTEGER,
    "config_pushed_at" TIMESTAMP(3),
    "config_acked_at" TIMESTAMP(3),
    "is_allowed" BOOLEAN NOT NULL DEFAULT false,
    "device_secret" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "assigned_firmware_id" TEXT,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_configs" (
    "id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "shunt_ohms" DOUBLE PRECISION NOT NULL DEFAULT 100.0,
    "ads_channel" INTEGER NOT NULL DEFAULT 0,
    "temp_range_min" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "temp_range_max" DOUBLE PRECISION NOT NULL DEFAULT 150.0,
    "pump_ml_per_step" DOUBLE PRECISION NOT NULL DEFAULT 0.125,
    "telemetry_interval_ms" INTEGER NOT NULL DEFAULT 10000,
    "safety_temp_max_c" DOUBLE PRECISION NOT NULL DEFAULT 95.0,
    "pump_max_pulses_hour" INTEGER NOT NULL DEFAULT 20,
    "default_target_temp_c" DOUBLE PRECISION NOT NULL DEFAULT 55.0,
    "default_ph_min" DOUBLE PRECISION NOT NULL DEFAULT 4.5,
    "default_ph_max" DOUBLE PRECISION NOT NULL DEFAULT 5.5,
    "default_reaction_min" INTEGER NOT NULL DEFAULT 120,
    "default_inactivation_temp_c" DOUBLE PRECISION NOT NULL DEFAULT 85.0,
    "default_inactivation_min" INTEGER NOT NULL DEFAULT 15,
    "config_version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "device_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "firmware_releases" (
    "id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "description" TEXT,
    "file_path" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "build_date" TIMESTAMP(3),
    "git_commit" TEXT,
    "target_board" TEXT NOT NULL DEFAULT 'esp32dev',
    "is_stable" BOOLEAN NOT NULL DEFAULT false,
    "is_deprecated" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,

    CONSTRAINT "firmware_releases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "devices_device_id_key" ON "devices"("device_id");

-- CreateIndex
CREATE UNIQUE INDEX "devices_mac_address_key" ON "devices"("mac_address");

-- CreateIndex
CREATE INDEX "devices_last_seen_at_idx" ON "devices"("last_seen_at");

-- CreateIndex
CREATE INDEX "devices_status_idx" ON "devices"("status");

-- CreateIndex
CREATE UNIQUE INDEX "device_configs_device_id_key" ON "device_configs"("device_id");

-- CreateIndex
CREATE UNIQUE INDEX "firmware_releases_version_key" ON "firmware_releases"("version");

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_assigned_firmware_id_fkey" FOREIGN KEY ("assigned_firmware_id") REFERENCES "firmware_releases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_configs" ADD CONSTRAINT "device_configs_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;
