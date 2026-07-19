/**
 * T051 — e2e ligero: invariante SQL documentada + contrato de migración.
 * No levanta flota ni publica MQTT. Valida que el artefacto de migración
 * declara unique parcial un RUNNING por tenant.
 */
import * as fs from 'fs';
import * as path from 'path';

describe('T051 migration artifact (one RUNNING per tenant)', () => {
  const sqlPath = path.join(
    __dirname,
    '../../prisma/migrations/20260719220000_ota_rollout_canary/migration.sql',
  );

  it('incluye unique parcial ota_rollouts_one_running_per_tenant', () => {
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toMatch(/ota_rollouts_one_running_per_tenant/);
    expect(sql).toMatch(/WHERE\s+"status"\s*=\s*'RUNNING'/);
    expect(sql).toMatch(/CREATE TABLE "ota_rollouts"/);
    expect(sql).toMatch(/"tenant_id" TEXT NOT NULL/);
    expect(sql).toMatch(/CREATE TABLE "ota_rollout_memberships"/);
    expect(sql).toMatch(/ota_rollout_memberships_rollout_id_device_id_key/);
    expect(sql).toMatch(/ALTER TABLE "ota_deployments" ADD COLUMN "rollout_id"/);
  });

  it('no toca paths 021/026 (guard documental del artefacto)', () => {
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql.toLowerCase()).not.toMatch(/modbus/);
    expect(sql.toLowerCase()).not.toMatch(/agitator/);
  });
});
