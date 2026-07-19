-- 023 T051: OtaRollout + memberships + enlace opcional en OtaDeployment.
-- Unique parcial: a lo sumo un rollout RUNNING por tenant (invariante DB).
-- NO aplicar en producción sin orden humana explícita.

CREATE TYPE "OtaRolloutStatus" AS ENUM (
  'DRAFT',
  'RUNNING',
  'PAUSED',
  'BLOCKED',
  'COMPLETED',
  'CANCELLED'
);

CREATE TYPE "OtaRolloutWave" AS ENUM ('W0', 'W1', 'W2');

CREATE TABLE "ota_rollouts" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "firmware_id" TEXT NOT NULL,
  "channel" TEXT NOT NULL DEFAULT 'canary',
  "status" "OtaRolloutStatus" NOT NULL DEFAULT 'DRAFT',
  "current_wave" "OtaRolloutWave" NOT NULL DEFAULT 'W0',
  "max_in_flight" INTEGER NOT NULL DEFAULT 1,
  "target_device_ids" JSONB NOT NULL,
  "w0_device_ids" JSONB NOT NULL,
  "blocked_reason" TEXT,
  "created_by" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ota_rollouts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ota_rollout_memberships" (
  "id" TEXT NOT NULL,
  "rollout_id" TEXT NOT NULL,
  "device_id" TEXT NOT NULL,
  "wave" "OtaRolloutWave" NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "excluded" BOOLEAN NOT NULL DEFAULT false,
  "deployment_id" TEXT,
  "trigger_published_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ota_rollout_memberships_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "ota_deployments" ADD COLUMN "rollout_id" TEXT;

CREATE UNIQUE INDEX "ota_rollouts_one_running_per_tenant"
  ON "ota_rollouts" ("tenant_id")
  WHERE "status" = 'RUNNING';

CREATE INDEX "ota_rollouts_tenant_id_status_idx" ON "ota_rollouts"("tenant_id", "status");
CREATE INDEX "ota_rollouts_firmware_id_idx" ON "ota_rollouts"("firmware_id");
CREATE INDEX "ota_deployments_rollout_id_idx" ON "ota_deployments"("rollout_id");

CREATE UNIQUE INDEX "ota_rollout_memberships_rollout_id_device_id_key"
  ON "ota_rollout_memberships"("rollout_id", "device_id");
CREATE UNIQUE INDEX "ota_rollout_memberships_deployment_id_key"
  ON "ota_rollout_memberships"("deployment_id");
CREATE INDEX "ota_rollout_memberships_rollout_id_wave_idx"
  ON "ota_rollout_memberships"("rollout_id", "wave");

ALTER TABLE "ota_rollouts"
  ADD CONSTRAINT "ota_rollouts_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ota_rollouts"
  ADD CONSTRAINT "ota_rollouts_firmware_id_fkey"
  FOREIGN KEY ("firmware_id") REFERENCES "firmware_releases"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ota_rollout_memberships"
  ADD CONSTRAINT "ota_rollout_memberships_rollout_id_fkey"
  FOREIGN KEY ("rollout_id") REFERENCES "ota_rollouts"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ota_rollout_memberships"
  ADD CONSTRAINT "ota_rollout_memberships_deployment_id_fkey"
  FOREIGN KEY ("deployment_id") REFERENCES "ota_deployments"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ota_deployments"
  ADD CONSTRAINT "ota_deployments_rollout_id_fkey"
  FOREIGN KEY ("rollout_id") REFERENCES "ota_rollouts"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
