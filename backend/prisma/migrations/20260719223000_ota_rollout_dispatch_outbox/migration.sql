-- 023 T052: outbox dispatch + sealed trigger payload + bridge durable.
-- Solo lab/dev controlado hasta orden humana.

CREATE TYPE "OtaDispatchState" AS ENUM ('PENDING', 'CLAIMED', 'PUBLISHED', 'SKIPPED');

ALTER TABLE "ota_rollout_memberships"
  ADD COLUMN IF NOT EXISTS "dispatch_state" "OtaDispatchState" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "claim_id" TEXT,
  ADD COLUMN IF NOT EXISTS "claimed_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "claim_lease_until" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "ota_rollout_memberships_rollout_id_dispatch_state_idx"
  ON "ota_rollout_memberships"("rollout_id", "dispatch_state");

ALTER TABLE "ota_deployments"
  ADD COLUMN IF NOT EXISTS "trigger_payload_sealed" TEXT,
  ADD COLUMN IF NOT EXISTS "manifest_expires_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "rollout_bridge_applied_at" TIMESTAMP(3);

-- Si lab ya tenía plaintext trigger_payload: eliminar (no migrar secreto en claro).
ALTER TABLE "ota_deployments" DROP COLUMN IF EXISTS "trigger_payload";
