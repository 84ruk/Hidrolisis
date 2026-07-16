-- AddColumn: versionInt en firmware_releases
-- DEFAULT 0 para compatibilidad con rows existentes (si los hay).
ALTER TABLE "firmware_releases" ADD COLUMN "version_int" INTEGER NOT NULL DEFAULT 0;

-- CreateEnum: estado del despliegue OTA
CREATE TYPE "OtaDeployStatus" AS ENUM ('PENDING', 'DOWNLOADING', 'VERIFYING', 'APPLYING', 'SUCCESS', 'ERROR', 'SKIPPED');

-- CreateTable: ota_deployments
CREATE TABLE "ota_deployments" (
    "id"                  TEXT NOT NULL,
    "firmware_id"         TEXT NOT NULL,
    "device_id"           TEXT NOT NULL,
    "update_id"           TEXT NOT NULL,
    "download_token_hash" TEXT NOT NULL,
    "token_expires_at"    TIMESTAMP(3) NOT NULL,
    "status"              "OtaDeployStatus" NOT NULL DEFAULT 'PENDING',
    "detail"              TEXT,
    "deployed_at"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at"        TIMESTAMP(3),

    CONSTRAINT "ota_deployments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ota_deployments_update_id_key" ON "ota_deployments"("update_id");
CREATE INDEX "ota_deployments_device_id_idx" ON "ota_deployments"("device_id");
CREATE INDEX "ota_deployments_status_idx"    ON "ota_deployments"("status");

-- AddForeignKey
ALTER TABLE "ota_deployments"
  ADD CONSTRAINT "ota_deployments_firmware_id_fkey"
  FOREIGN KEY ("firmware_id") REFERENCES "firmware_releases"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
