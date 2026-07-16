-- F5-A: Multi-tenant schema
-- Agrega modelo Tenant y columnas tenant_id a las entidades principales del dominio.
-- Todas las columnas son nullable para no romper datos existentes.
-- F5-B (TenantGuard) hará cumplir la restricción en el application layer.

-- ── Enum ────────────────────────────────────────────────────────────────────────
CREATE TYPE "TenantStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'DELETED');

-- ── Tabla tenants ───────────────────────────────────────────────────────────────
CREATE TABLE "tenants" (
    "id"         TEXT NOT NULL,
    "name"       TEXT NOT NULL,
    "slug"       TEXT NOT NULL,
    "status"     "TenantStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");
CREATE INDEX "tenants_status_idx" ON "tenants"("status");

-- ── users: FK a tenants ─────────────────────────────────────────────────────────
-- tenant_id ya existe como columna TEXT nullable; solo agregamos la FK.
ALTER TABLE "users"
    ADD CONSTRAINT "users_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

-- ── devices: tenant_id ──────────────────────────────────────────────────────────
ALTER TABLE "devices" ADD COLUMN "tenant_id" TEXT;
ALTER TABLE "devices"
    ADD CONSTRAINT "devices_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "devices_tenant_id_idx" ON "devices"("tenant_id");

-- ── reactor_recipes: tenant_id ──────────────────────────────────────────────────
ALTER TABLE "reactor_recipes" ADD COLUMN "tenant_id" TEXT;
ALTER TABLE "reactor_recipes"
    ADD CONSTRAINT "reactor_recipes_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "reactor_recipes_tenant_id_idx" ON "reactor_recipes"("tenant_id");

-- ── reactor_lots: tenant_id ─────────────────────────────────────────────────────
ALTER TABLE "reactor_lots" ADD COLUMN "tenant_id" TEXT;
ALTER TABLE "reactor_lots"
    ADD CONSTRAINT "reactor_lots_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "reactor_lots_tenant_id_idx" ON "reactor_lots"("tenant_id");

-- ── audit_logs: tenant_id ───────────────────────────────────────────────────────
ALTER TABLE "audit_logs" ADD COLUMN "tenant_id" TEXT;
ALTER TABLE "audit_logs"
    ADD CONSTRAINT "audit_logs_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "audit_logs_tenant_id_created_at_idx" ON "audit_logs"("tenant_id", "created_at");

-- ── operational_alerts: tenant_id ──────────────────────────────────────────────
ALTER TABLE "operational_alerts" ADD COLUMN "tenant_id" TEXT;
ALTER TABLE "operational_alerts"
    ADD CONSTRAINT "operational_alerts_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "operational_alerts_tenant_id_resolved_at_idx" ON "operational_alerts"("tenant_id", "resolved_at");
