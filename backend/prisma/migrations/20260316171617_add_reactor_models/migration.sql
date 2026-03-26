-- CreateEnum
CREATE TYPE "LotStatus" AS ENUM ('IDLE', 'RUNNING', 'COMPLETED', 'ABORTED');

-- CreateEnum
CREATE TYPE "ReactorState" AS ENUM ('IDLE', 'PRECHECK', 'PREHEAT', 'STABILIZE', 'REACTION', 'INACTIVATION', 'COMPLETE', 'ALARM', 'MANUAL');

-- CreateEnum
CREATE TYPE "AlarmType" AS ENUM ('TEMP_SENSOR_FAIL', 'TEMP_OVER_LIMIT', 'PH_SENSOR_FAIL', 'PH_DOSE_LIMIT', 'TANK_EMPTY', 'EMERGENCY_STOP', 'RESTART_DURING_PROCESS', 'GENERIC');

-- CreateEnum
CREATE TYPE "AlarmSeverity" AS ENUM ('WARNING', 'CRITICAL');

-- DropIndex
DROP INDEX "users_tenant_id_email_idx";

-- AlterTable
ALTER TABLE "users" ALTER COLUMN "first_name" DROP NOT NULL,
ALTER COLUMN "last_name" DROP NOT NULL;

-- CreateTable
CREATE TABLE "reactor_recipes" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "target_temp_c" DOUBLE PRECISION NOT NULL,
    "ph_min" DOUBLE PRECISION NOT NULL,
    "ph_max" DOUBLE PRECISION NOT NULL,
    "reaction_duration_min" INTEGER NOT NULL,
    "inactivation_temp_c" DOUBLE PRECISION NOT NULL,
    "inactivation_duration_min" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reactor_recipes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reactor_lots" (
    "id" TEXT NOT NULL,
    "recipe_id" TEXT NOT NULL,
    "status" "LotStatus" NOT NULL DEFAULT 'IDLE',
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reactor_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "telemetry_readings" (
    "id" TEXT NOT NULL,
    "lot_id" TEXT,
    "device_id" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "temp_c" DOUBLE PRECISION,
    "ph" DOUBLE PRECISION,
    "heater_on" BOOLEAN NOT NULL DEFAULT false,
    "pump_active" BOOLEAN NOT NULL DEFAULT false,
    "reactor_state" "ReactorState" NOT NULL DEFAULT 'IDLE',

    CONSTRAINT "telemetry_readings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reactor_alarms" (
    "id" TEXT NOT NULL,
    "lot_id" TEXT,
    "device_id" TEXT NOT NULL,
    "type" "AlarmType" NOT NULL DEFAULT 'GENERIC',
    "severity" "AlarmSeverity" NOT NULL DEFAULT 'WARNING',
    "message" TEXT NOT NULL,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reactor_alarms_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reactor_lots_status_idx" ON "reactor_lots"("status");

-- CreateIndex
CREATE INDEX "telemetry_readings_device_id_timestamp_idx" ON "telemetry_readings"("device_id", "timestamp");

-- CreateIndex
CREATE INDEX "telemetry_readings_lot_id_timestamp_idx" ON "telemetry_readings"("lot_id", "timestamp");

-- CreateIndex
CREATE INDEX "reactor_alarms_device_id_resolved_at_idx" ON "reactor_alarms"("device_id", "resolved_at");

-- CreateIndex
CREATE INDEX "reactor_alarms_lot_id_idx" ON "reactor_alarms"("lot_id");

-- AddForeignKey
ALTER TABLE "reactor_lots" ADD CONSTRAINT "reactor_lots_recipe_id_fkey" FOREIGN KEY ("recipe_id") REFERENCES "reactor_recipes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telemetry_readings" ADD CONSTRAINT "telemetry_readings_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "reactor_lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reactor_alarms" ADD CONSTRAINT "reactor_alarms_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "reactor_lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;
