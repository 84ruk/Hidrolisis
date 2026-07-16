/**
 * Máquina de estados pura — credential lifecycle F4 (spec).
 * Sin I/O, Prisma, MQTT ni Nest DI.
 */

export const CREDENTIAL_ROTATION_STATUSES = [
  'pending_delivery',
  'pending_device_save',
  'pending_broker_cutover',
  'pending_proof',
  'pending_finalize',
  'completed',
  'aborted',
  'failed_needs_operator',
] as const;

export type CredentialLifecycleStatus = (typeof CREDENTIAL_ROTATION_STATUSES)[number];

export const NON_TERMINAL_STATUSES: readonly CredentialLifecycleStatus[] = [
  'pending_delivery',
  'pending_device_save',
  'pending_broker_cutover',
  'pending_proof',
  'pending_finalize',
] as const;

export const TERMINAL_STATUSES: readonly CredentialLifecycleStatus[] = [
  'completed',
  'aborted',
  'failed_needs_operator',
] as const;

/** Statuses where /mqtt/auth may accept pendingSecretHash. */
export const PENDING_AUTH_ELIGIBLE_STATUSES: readonly CredentialLifecycleStatus[] = [
  'pending_broker_cutover',
  'pending_proof',
  'pending_finalize',
] as const;

/**
 * Eventos de la máquina (sin side-effects).
 * Mensajes duplicados se modelan como el mismo evento en el mismo estado.
 */
export type CredentialLifecycleEvent =
  | 'prepare_published'
  | 'saved_ok'
  | 'saved_error'
  | 'prepare_timeout'
  | 'commit_published'
  | 'proof_triple_ok'
  | 'proof_timeout'
  | 'abort'
  | 'finalized'
  | 'finalize_timeout'
  | 'crash_pre_publish'
  | 'irrecoverable';

const TRANSITIONS: Readonly<
  Partial<
    Record<
      CredentialLifecycleStatus,
      Partial<Record<CredentialLifecycleEvent, CredentialLifecycleStatus>>
    >
  >
> = {
  pending_delivery: {
    prepare_published: 'pending_device_save',
    crash_pre_publish: 'aborted',
    abort: 'aborted',
    irrecoverable: 'failed_needs_operator',
  },
  pending_device_save: {
    saved_ok: 'pending_broker_cutover',
    saved_error: 'aborted',
    prepare_timeout: 'aborted',
    abort: 'aborted',
    irrecoverable: 'failed_needs_operator',
  },
  pending_broker_cutover: {
    commit_published: 'pending_proof',
    abort: 'aborted',
    irrecoverable: 'failed_needs_operator',
  },
  pending_proof: {
    proof_triple_ok: 'pending_finalize',
    proof_timeout: 'aborted',
    abort: 'aborted',
    irrecoverable: 'failed_needs_operator',
  },
  pending_finalize: {
    finalized: 'completed',
    finalize_timeout: 'failed_needs_operator',
    // abort en finalize no es el camino feliz; irrecoverable / timeout → failed
    irrecoverable: 'failed_needs_operator',
  },
};

export function isTerminalStatus(status: CredentialLifecycleStatus): boolean {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

export function isNonTerminalStatus(status: CredentialLifecycleStatus): boolean {
  return (NON_TERMINAL_STATUSES as readonly string[]).includes(status);
}

export function isPendingAuthEligible(status: CredentialLifecycleStatus): boolean {
  return (PENDING_AUTH_ELIGIBLE_STATUSES as readonly string[]).includes(status);
}

/**
 * Flag false bloquea iniciar una rotación nueva.
 * No bloquea recovery/auth de una rotación ya no-terminal.
 */
export function canStartNewRotation(lifecycleEnabled: boolean): boolean {
  return lifecycleEnabled === true;
}

/**
 * Recovery/auth de rotación activa permitido aunque flag esté off.
 */
export function canRecoverOrAuthActiveRotation(
  lifecycleEnabled: boolean,
  status: CredentialLifecycleStatus,
): boolean {
  if (isNonTerminalStatus(status)) return true;
  return lifecycleEnabled === true;
}

/**
 * Proof válido solo con clocks de recepción Nest:
 * pendingAuthAt ≤ connectedAt < proofHeartbeatAt
 * (todos definidos).
 */
export function isProofTripleValid(clocks: {
  pendingAuthAt: Date | null | undefined;
  connectedAt: Date | null | undefined;
  proofHeartbeatAt: Date | null | undefined;
}): boolean {
  const { pendingAuthAt, connectedAt, proofHeartbeatAt } = clocks;
  if (!pendingAuthAt || !connectedAt || !proofHeartbeatAt) return false;
  const a = pendingAuthAt.getTime();
  const c = connectedAt.getTime();
  const h = proofHeartbeatAt.getTime();
  if (Number.isNaN(a) || Number.isNaN(c) || Number.isNaN(h)) return false;
  return a <= c && c < h;
}

/** ¿Se puede aceptar un mensaje connected? Requiere pendingAuthAt ya seteado. */
export function canAcceptConnected(pendingAuthAt: Date | null | undefined): boolean {
  return pendingAuthAt instanceof Date && !Number.isNaN(pendingAuthAt.getTime());
}

/** Heartbeat cuenta solo si recepción Nest es estrictamente posterior a connectedAt. */
export function canAcceptProofHeartbeat(
  connectedAt: Date | null | undefined,
  heartbeatReceivedAt: Date,
): boolean {
  if (!connectedAt || Number.isNaN(connectedAt.getTime())) return false;
  return heartbeatReceivedAt.getTime() > connectedAt.getTime();
}

/**
 * En pending_finalize ambos hashes (current + pending) siguen válidos.
 */
export function retainsBothHashes(status: CredentialLifecycleStatus): boolean {
  return status === 'pending_finalize' || status === 'pending_broker_cutover' || status === 'pending_proof';
}

export type TransitionResult =
  | { ok: true; next: CredentialLifecycleStatus; changed: boolean }
  | { ok: false; reason: 'invalid_transition' | 'terminal' };

/**
 * Aplica un evento. En estado terminal, o evento no aplicable:
 * - finalized/finalize_timeout/proof duplicados en el estado "correcto" ya
 *   alcanzado → idempotente (changed: false, ok: true, next = current)
 *   cuando el evento es no-op seguro según spec.
 */
export function applyTransition(
  current: CredentialLifecycleStatus,
  event: CredentialLifecycleEvent,
): TransitionResult {
  if (isTerminalStatus(current)) {
    // Mensajes tardíos / duplicados tras terminal → no-op idempotente
    return { ok: true, next: current, changed: false };
  }

  const next = TRANSITIONS[current]?.[event];
  if (next !== undefined) {
    return { ok: true, next, changed: next !== current };
  }

  // Idempotencia: eventos que "ya ocurrieron" en el estado actual
  if (isIdempotentNoOp(current, event)) {
    return { ok: true, next: current, changed: false };
  }

  return { ok: false, reason: 'invalid_transition' };
}

function isIdempotentNoOp(
  status: CredentialLifecycleStatus,
  event: CredentialLifecycleEvent,
): boolean {
  // Duplicado finalize request mientras ya estamos en pending_finalize
  if (status === 'pending_finalize' && event === 'proof_triple_ok') return true;
  // Duplicado finalized ya procesado se maneja en terminal completed arriba
  // Duplicado commit mientras ya en pending_proof
  if (status === 'pending_proof' && event === 'commit_published') return true;
  // Duplicado saved_ok ya avanzado
  if (status === 'pending_broker_cutover' && event === 'saved_ok') return true;
  // Duplicado prepare_published
  if (status === 'pending_device_save' && event === 'prepare_published') return true;
  return false;
}

export function getAllowedEvents(
  status: CredentialLifecycleStatus,
): CredentialLifecycleEvent[] {
  if (isTerminalStatus(status)) return [];
  const map = TRANSITIONS[status];
  if (!map) return [];
  return Object.keys(map) as CredentialLifecycleEvent[];
}
