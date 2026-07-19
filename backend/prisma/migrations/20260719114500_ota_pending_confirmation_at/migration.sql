-- 023 T025: marca el inicio de la ventana de confirmación remota.
-- timed_out = remoto no confirmado; ≠ rollback garantizado.
ALTER TABLE "ota_deployments" ADD COLUMN "pending_confirmation_at" TIMESTAMP(3);
