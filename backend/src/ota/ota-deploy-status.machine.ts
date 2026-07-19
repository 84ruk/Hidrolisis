/**
 * Máquina de estados OTA deployment (023 §8) — pura, sin I/O.
 *
 * F6-A usaba SUCCESS/ERROR/SKIPPED/APPLYING. 023 añade
 * PENDING_CONFIRMATION, CONFIRMED, TIMED_OUT, ROLLED_BACK, FAILED, GATE_SKIPPED.
 * Los valores legacy siguen siendo terminales válidos (filas antiguas).
 */

export const OTA_STATUS_QUEUED = 'PENDING';
export const OTA_STATUS_PENDING_CONFIRMATION = 'PENDING_CONFIRMATION';
export const OTA_STATUS_CONFIRMED = 'CONFIRMED';
export const OTA_STATUS_TIMED_OUT = 'TIMED_OUT';
export const OTA_STATUS_ROLLED_BACK = 'ROLLED_BACK';
export const OTA_STATUS_FAILED = 'FAILED';
export const OTA_STATUS_GATE_SKIPPED = 'GATE_SKIPPED';

/** Terminales: no se sobrescriben con status posteriores. */
const TERMINAL = new Set<string>([
  'SUCCESS', // legacy ≡ confirmed
  'CONFIRMED',
  'ERROR', // legacy ≡ failed
  'FAILED',
  'SKIPPED', // legacy ≡ gate_skipped
  'GATE_SKIPPED',
  'TIMED_OUT',
  'ROLLED_BACK',
]);

export function isOtaDeployTerminal(status: string): boolean {
  return TERMINAL.has(status);
}

/** En vuelo: Device.status = UPDATING. */
export const OTA_IN_FLIGHT_STATUSES = [
  'PENDING',
  'DOWNLOADING',
  'VERIFYING',
  'APPLYING',
  'PENDING_CONFIRMATION',
] as const;

export function isOtaDeployInFlight(status: string): boolean {
  return (OTA_IN_FLIGHT_STATUSES as readonly string[]).includes(status);
}

/** Éxito de update (device appliedFirmwareVersion). */
export function isOtaDeploySuccess(status: string): boolean {
  return status === 'CONFIRMED' || status === 'SUCCESS';
}

/** Fallo que incrementa otaFailureCount. */
export function isOtaDeployFailureCount(status: string): boolean {
  return status === 'FAILED' || status === 'ERROR' || status === 'ROLLED_BACK';
}

/**
 * Mapea payload MQTT del device → estado normativo (o null si desconocido).
 * `detail` distingue rolled_back de failed genérico.
 */
export function mapDeviceOtaStatusPayload(
  rawStatus: string,
  detail?: string | null,
): string {
  const raw = (rawStatus ?? '').toLowerCase().trim();
  const d = (detail ?? '').toLowerCase();

  if (raw === 'downloading') return 'DOWNLOADING';
  if (raw === 'verifying') return 'VERIFYING';
  if (raw === 'applying') return 'APPLYING';
  if (raw === 'rebooting') return 'PENDING_CONFIRMATION';
  if (raw === 'success') return 'CONFIRMED';
  if (raw === 'skipped' || raw === 'gate_skipped') return 'GATE_SKIPPED';
  if (raw === 'timed_out') return 'TIMED_OUT';
  if (raw === 'rolled_back') return 'ROLLED_BACK';
  if (raw === 'error') {
    if (d.includes('rolled_back')) return 'ROLLED_BACK';
    return 'FAILED';
  }
  // Desconocido → failed (fail-closed en mapping)
  return 'FAILED';
}

export type OtaStatusResolveResult =
  | { ok: true; next: string; terminal: boolean }
  | { ok: false; reason: 'terminal' | 'noop' };

/**
 * Resuelve transición. No avanza si el deployment ya es terminal.
 * No valida grafo estricto de fases (device puede reordenar en edge cases);
 * sí garantiza anti-sobrescritura de terminales.
 */
export function resolveOtaDeployStatusUpdate(
  currentStatus: string,
  rawStatus: string,
  detail?: string | null,
): OtaStatusResolveResult {
  if (isOtaDeployTerminal(currentStatus)) {
    return { ok: false, reason: 'terminal' };
  }

  const next = mapDeviceOtaStatusPayload(rawStatus, detail);
  if (next === currentStatus) {
    return { ok: false, reason: 'noop' };
  }

  return {
    ok: true,
    next,
    terminal: isOtaDeployTerminal(next),
  };
}
