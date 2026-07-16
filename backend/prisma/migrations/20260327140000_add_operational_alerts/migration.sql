-- CreateEnum
CREATE TYPE "OperationalAlertType" AS ENUM (
  'CONFIG_RETRY_EXHAUSTED',
  'DEVICE_UNAUTHORIZED',
  'CONFIG_REJECTED',
  'MAC_CONFLICT'
);

-- CreateEnum
CREATE TYPE "OperationalAlertSeverity" AS ENUM (
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL'
);

-- CreateTable
CREATE TABLE "operational_alerts" (
  "id" TEXT NOT NULL,
  "type" "OperationalAlertType" NOT NULL,
  "severity" "OperationalAlertSeverity" NOT NULL,
  "message" TEXT NOT NULL,
  "entity" TEXT,
  "entity_id" TEXT,
  "occurrences" INTEGER NOT NULL DEFAULT 1,
  "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolved_at" TIMESTAMP(3),
  "resolved_by_id" TEXT,
  "resolved_by_email" TEXT,
  "resolved_by_role" TEXT,
  "metadata" JSONB,

  CONSTRAINT "operational_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "operational_alerts_type_resolved_at_idx" ON "operational_alerts"("type", "resolved_at");

-- CreateIndex
CREATE INDEX "operational_alerts_severity_resolved_at_idx" ON "operational_alerts"("severity", "resolved_at");

-- CreateIndex
CREATE INDEX "operational_alerts_entity_entity_id_idx" ON "operational_alerts"("entity", "entity_id");

-- CreateIndex
CREATE INDEX "operational_alerts_last_seen_at_idx" ON "operational_alerts"("last_seen_at");
