/**
 * Política de confirmación remota OTA (023 T025 / ADR-B1 §5.2 + §7).
 *
 * `timed_out` = sin confirmación remota a tiempo.
 * NO implica rollback del device; rollback solo con evidencia (`rolled_back`).
 */

/** ADR-B1 §7 — Confirmación remota → timed_out (propuesta adoptada en T025). */
export const OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES = 15;

export const OTA_REMOTE_CONFIRM_TIMEOUT_MS =
  OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES * 60 * 1000;

/** Detail persistido en OtaDeployment al expirar el watchdog (no “rolled_back”). */
export const OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL =
  'remote_confirmation_timed_out';

/**
 * ¿La ventana de confirmación remota ya venció?
 * Si no hay `pendingConfirmationAt`, no se infiere timeout (fail-open al watchdog).
 */
export function isRemoteConfirmTimedOut(
  pendingConfirmationAt: Date | null | undefined,
  now: Date,
  timeoutMs: number = OTA_REMOTE_CONFIRM_TIMEOUT_MS,
): boolean {
  if (!pendingConfirmationAt) return false;
  if (timeoutMs < 1) return false;
  return now.getTime() - pendingConfirmationAt.getTime() >= timeoutMs;
}
