-- F4 C1: DeviceCredentialRotation lifecycle model
-- Enum values are snake_case (identical to Prisma CredentialRotationStatus).
-- device_id FK → devices.id (cuid PK), NOT devices.device_id (MQTT string).
-- pending_secret_hash stores argon2 only; never plaintext.

CREATE TYPE "CredentialRotationStatus" AS ENUM (
    'pending_delivery',
    'pending_device_save',
    'pending_broker_cutover',
    'pending_proof',
    'pending_finalize',
    'completed',
    'aborted',
    'failed_needs_operator'
);

CREATE TABLE "device_credential_rotations" (
    "id"                      TEXT NOT NULL,
    "rotation_id"             TEXT NOT NULL,
    "device_id"               TEXT NOT NULL,
    "status"                  "CredentialRotationStatus" NOT NULL,
    "pending_secret_hash"     TEXT,
    "actor_user_id"           TEXT,
    "reason"                  TEXT,
    "pending_auth_at"         TIMESTAMP(3),
    "connected_at"            TIMESTAMP(3),
    "proof_heartbeat_at"      TIMESTAMP(3),
    "prepare_published_at"    TIMESTAMP(3),
    "saved_at"                TIMESTAMP(3),
    "commit_published_at"     TIMESTAMP(3),
    "finalize_published_at"   TIMESTAMP(3),
    "finalized_at"            TIMESTAMP(3),
    "proof_at"                TIMESTAMP(3),
    "completed_at"            TIMESTAMP(3),
    "aborted_at"              TIMESTAMP(3),
    "failed_at"               TIMESTAMP(3),
    "created_at"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"              TIMESTAMP(3) NOT NULL,

    CONSTRAINT "device_credential_rotations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "device_credential_rotations_rotation_id_key"
    ON "device_credential_rotations"("rotation_id");

CREATE INDEX "device_credential_rotations_device_id_idx"
    ON "device_credential_rotations"("device_id");

-- One non-terminal rotation per device (partial unique).
CREATE UNIQUE INDEX "device_credential_rotation_one_active_per_device"
    ON "device_credential_rotations" ("device_id")
    WHERE "status" IN (
        'pending_delivery',
        'pending_device_save',
        'pending_broker_cutover',
        'pending_proof',
        'pending_finalize'
    );

ALTER TABLE "device_credential_rotations"
    ADD CONSTRAINT "device_credential_rotations_device_id_fkey"
    FOREIGN KEY ("device_id") REFERENCES "devices"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
