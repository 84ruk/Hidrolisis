/**
 * T051 — Metadata de auditoría durable para acciones mutantes del control plane.
 * Sin secretos / tokens / updateId (device deploy llega en T052).
 */
export type RolloutAuditSnapshot = {
  id: string;
  tenantId: string;
  status: string;
  currentWave?: string;
  maxInFlight?: number;
  firmwareId?: string;
};

export function rolloutMutationAuditMetadata(
  rollout: RolloutAuditSnapshot,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    rolloutId: rollout.id,
    tenantId: rollout.tenantId,
    status: rollout.status,
    ...extra,
  };
}
