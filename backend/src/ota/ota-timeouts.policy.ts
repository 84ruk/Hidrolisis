/**
 * 023 T012 — Timeouts OTA congelados (sin I/O).
 * Contrato: specs/023-robust-ota/OTA_TIMEOUTS_T012.md
 *
 * Invariante dura:
 *   tokenExpiresAt.getTime() <= manifestExpiresAt.getTime()
 * para cualquier configuración válida (cap, no solo default 15).
 */

/** Ventana firmada issuedAt→expiresAt (minutos). */
export const OTA_MANIFEST_WINDOW_MINUTES_DEFAULT = 15;

/** TTL token descarga (minutos); MUST ≤ ventana manifest. */
export const OTA_TOKEN_EXPIRY_MINUTES_DEFAULT = 15;

/** Confirmación remota → TIMED_OUT (minutos). Adoptado T025. */
export const OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES_DEFAULT = 15;

/** Frescura elegibilidad sobre receivedAt servidor (ms). Adoptado T014. */
export const OTA_ELIGIBILITY_FRESHNESS_MS = 90_000;

/**
 * Timeout HTTP de conexión/inactividad en edge (ms).
 * NO es techo total de descarga.
 */
export const OTA_HTTP_INACTIVITY_TIMEOUT_MS = 60_000;

export type OtaDownloadDeadlines = {
  /** Copia de `now` del cálculo (un único instante). */
  issuedAt: Date;
  manifestExpiresAt: Date;
  tokenExpiresAt: Date;
  /** TTL efectivo del token en ms (siempre ≤ ventana manifest). */
  tokenTtlMs: number;
  manifestWindowMs: number;
};

function requirePositiveMinutes(
  value: unknown,
  errorCode: string,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    throw new Error(errorCode);
  }
  return value;
}

/**
 * Calcula issuedAt / expiresAt de manifest y tokenExpiresAt.
 *
 * - Usa **un único** `now` (ms) para issuedAt, manifest y token.
 * - Cap: `tokenTtlMs = min(token, window)` ⇒ `tokenExpiresAt ≤ manifestExpiresAt`.
 * - No toca filas existentes: solo se invoca al **crear** deployment.
 */
export function computeOtaDownloadDeadlines(input: {
  now: Date;
  manifestWindowMinutes: unknown;
  tokenExpiryMinutes: unknown;
}): OtaDownloadDeadlines {
  const windowMin = requirePositiveMinutes(
    input.manifestWindowMinutes,
    'manifest_window_minutes_invalid',
  );
  const tokenMin = requirePositiveMinutes(
    input.tokenExpiryMinutes,
    'token_expiry_minutes_invalid',
  );

  // Un solo instante — no volver a leer el reloj.
  const issuedAtMs = input.now.getTime();
  if (!Number.isFinite(issuedAtMs)) {
    throw new Error('now_invalid');
  }
  const issuedAt = new Date(issuedAtMs);

  const manifestWindowMs = Math.floor(windowMin) * 60_000;
  const requestedTokenMs = Math.floor(tokenMin) * 60_000;
  const tokenTtlMs = Math.min(requestedTokenMs, manifestWindowMs);

  const manifestExpiresAt = new Date(issuedAtMs + manifestWindowMs);
  // Cap explícito por instante (defensa en profundidad frente a errores de aritmética).
  const tokenExpiresAtMs = Math.min(
    issuedAtMs + tokenTtlMs,
    manifestExpiresAt.getTime(),
  );
  const tokenExpiresAt = new Date(tokenExpiresAtMs);

  if (tokenExpiresAt.getTime() > manifestExpiresAt.getTime()) {
    throw new Error('token_expires_after_manifest');
  }

  return {
    issuedAt,
    manifestExpiresAt,
    tokenExpiresAt,
    tokenTtlMs: tokenExpiresAtMs - issuedAtMs,
    manifestWindowMs,
  };
}
