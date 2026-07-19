-- 023 T042: snapshot de elegibilidad OTA en Device (aditivo, nullable).
-- receivedAt siempre lo asigna el backend al recibir un snapshot válido.
-- NO aplicar en producción sin orden humana explícita.

ALTER TABLE "devices" ADD COLUMN "ota_eligibility" TEXT;
ALTER TABLE "devices" ADD COLUMN "ota_eligibility_reasons" JSONB;
ALTER TABLE "devices" ADD COLUMN "ota_eligibility_received_at" TIMESTAMP(3);
