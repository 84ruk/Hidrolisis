/**
 * Gate de elegibilidad OTA (023 T042 / T014).
 * Puro: sin I/O. receivedAt siempre proviene del backend.
 */

export const OTA_ELIGIBILITY_FRESHNESS_MS = 90_000;

export type OtaEligibilityValue = 'idle' | 'active' | 'unknown';

export type OtaEligibilitySnapshot = {
  otaEligibility: OtaEligibilityValue | null;
  otaEligibilityReasons: string[] | null;
  otaEligibilityReceivedAt: Date | null;
};

export type OtaGateAllow = { allow: true };
export type OtaGateSkip = {
  allow: false;
  detail:
    | 'edge_state_active'
    | 'edge_state_unknown'
    | 'edge_snapshot_stale';
};
export type OtaGateResult = OtaGateAllow | OtaGateSkip;

const ELIGIBILITY_SET = new Set<string>(['idle', 'active', 'unknown']);

/**
 * Valida payload HB de elegibilidad (contrato T014 §1).
 * idle ⇒ reasons []; active/unknown ⇒ reasons no vacías.
 */
export function parseOtaEligibilityFromHeartbeat(raw: {
  otaEligibility?: unknown;
  otaEligibilityReasons?: unknown;
}):
  | { ok: true; eligibility: OtaEligibilityValue; reasons: string[] }
  | { ok: false } {
  if (raw.otaEligibility === undefined || raw.otaEligibility === null) {
    return { ok: false };
  }
  if (typeof raw.otaEligibility !== 'string') {
    return { ok: false };
  }
  if (!ELIGIBILITY_SET.has(raw.otaEligibility)) {
    return { ok: false };
  }
  const eligibility = raw.otaEligibility as OtaEligibilityValue;

  if (!Array.isArray(raw.otaEligibilityReasons)) {
    return { ok: false };
  }
  if (!raw.otaEligibilityReasons.every((r) => typeof r === 'string')) {
    return { ok: false };
  }
  const reasons = raw.otaEligibilityReasons as string[];

  if (eligibility === 'idle') {
    if (reasons.length !== 0) {
      return { ok: false };
    }
  } else if (reasons.length === 0) {
    return { ok: false };
  }

  return { ok: true, eligibility, reasons };
}

/**
 * Evalúa si el deploy puede publicar trigger.
 * now debe ser reloj servidor (o FIXED_NOW en tests).
 */
export function evaluateOtaEligibilityGate(
  snap: OtaEligibilitySnapshot,
  now: Date,
): OtaGateResult {
  const eligibility = snap.otaEligibility;
  const reasons = snap.otaEligibilityReasons;
  const receivedAt = snap.otaEligibilityReceivedAt;

  if (
    eligibility == null ||
    receivedAt == null ||
    !Array.isArray(reasons)
  ) {
    return { allow: false, detail: 'edge_snapshot_stale' };
  }

  const ageMs = now.getTime() - receivedAt.getTime();
  if (ageMs > OTA_ELIGIBILITY_FRESHNESS_MS) {
    return { allow: false, detail: 'edge_snapshot_stale' };
  }

  if (eligibility === 'active') {
    return { allow: false, detail: 'edge_state_active' };
  }
  if (eligibility === 'unknown') {
    return { allow: false, detail: 'edge_state_unknown' };
  }

  // idle
  if (reasons.length !== 0) {
    return { allow: false, detail: 'edge_state_unknown' };
  }

  return { allow: true };
}
