/**
 * 023 T051 — Política pura de cohortes / waves / contabilidad (sin I/O).
 * Contrato: PHASE5_ROLLOUT_RECOVERY_DECISION.md §2–§3.
 */

export type OtaRolloutWave = 'W0' | 'W1' | 'W2';

export type OtaRolloutControlStatus =
  | 'DRAFT'
  | 'RUNNING'
  | 'PAUSED'
  | 'BLOCKED'
  | 'COMPLETED'
  | 'CANCELLED';

export interface RolloutMembershipPlan {
  deviceId: string;
  wave: OtaRolloutWave;
  ordinal: number;
}

/** W1_size = min(3, max(1, ceil(5% elegibles))) si elegibles ≥ 1; si no, 0. */
export function computeW1Size(eligibleCount: number): number {
  if (eligibleCount < 1) {
    return 0;
  }
  return Math.min(3, Math.max(1, Math.ceil(0.05 * eligibleCount)));
}

export function maxInFlightForWave(wave: OtaRolloutWave): number {
  return wave === 'W2' ? 3 : 1;
}

/**
 * Congela memberships: cada device una vez; W0 ⊆ target; W1 = primeros W1_size
 * de elegibles en el orden de targetDeviceIds.
 */
export function buildMembershipPlans(
  targetDeviceIds: string[],
  w0DeviceIds: string[],
): RolloutMembershipPlan[] {
  if (targetDeviceIds.length === 0) {
    throw new Error('target_device_ids_empty');
  }
  const seen = new Set<string>();
  for (const id of targetDeviceIds) {
    if (!id || seen.has(id)) {
      throw new Error('target_device_ids_duplicate_or_empty');
    }
    seen.add(id);
  }
  const targetSet = seen;
  const w0Set = new Set<string>();
  for (const id of w0DeviceIds) {
    if (!targetSet.has(id)) {
      throw new Error('w0_not_subset_of_target');
    }
    if (w0Set.has(id)) {
      throw new Error('w0_duplicate');
    }
    w0Set.add(id);
  }

  const elegibles = targetDeviceIds.filter((id) => !w0Set.has(id));
  const w1Size = computeW1Size(elegibles.length);
  const w1Set = new Set(elegibles.slice(0, w1Size));

  return targetDeviceIds.map((deviceId, ordinal) => {
    let wave: OtaRolloutWave = 'W2';
    if (w0Set.has(deviceId)) {
      wave = 'W0';
    } else if (w1Set.has(deviceId)) {
      wave = 'W1';
    }
    return { deviceId, wave, ordinal };
  });
}

const IN_FLIGHT = new Set([
  'PENDING',
  'DOWNLOADING',
  'VERIFYING',
  'APPLYING',
  'PENDING_CONFIRMATION',
]);

export function isDeployInFlight(status: string | null | undefined): boolean {
  return status != null && IN_FLIGHT.has(status);
}

/**
 * T052 §3 / review — slot in-flight:
 * - CLAIMED siempre (aunque publish pendiente)
 * - PUBLISHED mientras el deployment siga no-terminal
 * - cualquier deployment no-terminal ligado
 * PENDING (no claimed) / SKIPPED / PUBLISHED+terminal no ocupan.
 */
export function membershipOccupiesInFlightSlot(m: {
  dispatchState: string;
  deployStatus?: string | null;
}): boolean {
  if (m.dispatchState === 'CLAIMED') {
    return true;
  }
  // PUBLISHED + non-terminal (y cualquier otro estado con deploy in-flight)
  return isDeployInFlight(m.deployStatus ?? null);
}

/** GATE_SKIPPED no es éxito ni in-flight. */
export function isGateSkipped(status: string | null | undefined): boolean {
  return status === 'GATE_SKIPPED';
}

export function isBlockingDeployStatus(status: string | null | undefined): boolean {
  return status === 'FAILED' || status === 'ROLLED_BACK' || status === 'TIMED_OUT';
}

export function isWaveSuccessful(
  members: Array<{ excluded: boolean; deployStatus: string | null }>,
): boolean {
  if (members.length === 0) {
    return true;
  }
  return members.every((m) => m.excluded || m.deployStatus === 'CONFIRMED');
}

/**
 * Promote manual: solo RUNNING + wave actual exitosa.
 * Nunca auto-promote; caller debe invocar explícitamente.
 */
export function assertCanPromote(input: {
  controlStatus: OtaRolloutControlStatus;
  currentWaveSuccessful: boolean;
  currentWave: OtaRolloutWave;
}): { ok: true; nextWave: OtaRolloutWave } | { ok: false; reason: string } {
  if (input.controlStatus !== 'RUNNING') {
    return { ok: false, reason: 'rollout_not_running' };
  }
  if (!input.currentWaveSuccessful) {
    return { ok: false, reason: 'wave_not_successful' };
  }
  if (input.currentWave === 'W0') {
    return { ok: true, nextWave: 'W1' };
  }
  if (input.currentWave === 'W1') {
    return { ok: true, nextWave: 'W2' };
  }
  return { ok: false, reason: 'already_at_w2' };
}

export function nextControlAfterPause(
  status: OtaRolloutControlStatus,
): OtaRolloutControlStatus {
  if (status === 'PAUSED') {
    return 'PAUSED'; // idempotent
  }
  if (status === 'RUNNING') {
    return 'PAUSED';
  }
  throw new Error(`pause_invalid_from_${status}`);
}

export function nextControlAfterResume(
  status: OtaRolloutControlStatus,
): OtaRolloutControlStatus {
  if (status === 'RUNNING') {
    return 'RUNNING'; // idempotent
  }
  if (status === 'PAUSED') {
    return 'RUNNING';
  }
  throw new Error(`resume_invalid_from_${status}`);
}

/** CANCELLED desde estados no terminales de éxito. */
export function nextControlAfterCancel(
  status: OtaRolloutControlStatus,
): OtaRolloutControlStatus {
  if (status === 'CANCELLED') {
    return 'CANCELLED';
  }
  if (
    status === 'DRAFT' ||
    status === 'RUNNING' ||
    status === 'PAUSED' ||
    status === 'BLOCKED'
  ) {
    return 'CANCELLED';
  }
  throw new Error(`cancel_invalid_from_${status}`);
}

/**
 * T050 §4.2: BLOCKED solo se desbloquea con acción explícita → PAUSED | RUNNING.
 * Requiere reason no vacío (evidencia humana).
 */
export function nextControlAfterUnblock(
  status: OtaRolloutControlStatus,
  target: 'PAUSED' | 'RUNNING',
  reason: string,
): OtaRolloutControlStatus {
  if (!reason || !reason.trim()) {
    throw new Error('unblock_reason_required');
  }
  if (status !== 'BLOCKED') {
    throw new Error(`unblock_invalid_from_${status}`);
  }
  return target;
}

/** Promote / start / mutaciones de cohorte prohibidas en estos estados. */
export function assertControlAllowsMutation(
  status: OtaRolloutControlStatus,
  action: 'start' | 'promote' | 'mutate_cohort',
): void {
  if (action === 'mutate_cohort') {
    throw new Error('cohort_immutable');
  }
  if (status === 'COMPLETED' || status === 'CANCELLED') {
    throw new Error(`${action}_invalid_from_${status}`);
  }
  if (status === 'BLOCKED' && (action === 'start' || action === 'promote')) {
    throw new Error(`${action}_invalid_from_BLOCKED`);
  }
  if (status === 'PAUSED' && action === 'promote') {
    throw new Error('promote_invalid_from_PAUSED');
  }
}

export function requireNonEmptyTenantId(tenantId: string | null | undefined): string {
  if (tenantId == null || String(tenantId).trim() === '') {
    throw new Error('tenant_id_required');
  }
  return String(tenantId).trim();
}

/** T054 — Contadores de cohorte/wave (sin secretos). */
export type WaveCohortCounts = {
  confirmed: number;
  gateSkipped: number;
  timedOut: number;
  rolledBack: number;
  failed: number;
  inFlight: number;
  pendingDispatch: number;
  other: number;
};

/**
 * Resume memberships de una wave (o cohorte completa).
 * `GATE_SKIPPED` no suma a confirmed ni a inFlight.
 * Slot CLAIMED cuenta como inFlight aunque deploy aún PENDING.
 */
export function summarizeWaveCohortCounts(
  members: Array<{
    excluded?: boolean;
    dispatchState?: string | null;
    deployStatus?: string | null;
  }>,
): WaveCohortCounts {
  const counts: WaveCohortCounts = {
    confirmed: 0,
    gateSkipped: 0,
    timedOut: 0,
    rolledBack: 0,
    failed: 0,
    inFlight: 0,
    pendingDispatch: 0,
    other: 0,
  };
  for (const m of members) {
    if (m.excluded) {
      continue;
    }
    const status = m.deployStatus ?? null;
    const dispatch = m.dispatchState ?? null;
    if (membershipOccupiesInFlightSlot({
      dispatchState: dispatch ?? 'PENDING',
      deployStatus: status,
    })) {
      counts.inFlight += 1;
      continue;
    }
    if (dispatch === 'PENDING' && status == null) {
      counts.pendingDispatch += 1;
      continue;
    }
    switch (status) {
      case 'CONFIRMED':
      case 'SUCCESS':
        counts.confirmed += 1;
        break;
      case 'GATE_SKIPPED':
        counts.gateSkipped += 1;
        break;
      case 'TIMED_OUT':
        counts.timedOut += 1;
        break;
      case 'ROLLED_BACK':
        counts.rolledBack += 1;
        break;
      case 'FAILED':
        counts.failed += 1;
        break;
      default:
        counts.other += 1;
        break;
    }
  }
  return counts;
}
