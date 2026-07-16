/**
 * Helpers puros de recovery F4 — sin I/O ni mutaciones.
 * El servicio decide cuándo aplicar; no hay onModuleInit automático.
 */

import {
  canRecoverOrAuthActiveRotation,
  isNonTerminalStatus,
  type CredentialLifecycleStatus,
} from './credential-lifecycle.states';

export type RecoveryAction =
  | { action: 'none' }
  | { action: 're_publish_prepare' }
  | { action: 're_publish_commit' }
  | { action: 're_publish_finalize' }
  | { action: 'abort_pre_saved' };

/**
 * Decide la acción de recovery para una fila existente.
 * No genera plaintext nuevo: re_publish_prepare solo si el caller aún tiene
 * el secret en memoria (fuera de este helper).
 */
export function planRecoveryAction(input: {
  lifecycleEnabled: boolean;
  status: CredentialLifecycleStatus;
  /** true si el proceso aún tiene el plaintext del prepare (raro tras crash). */
  hasPlaintextInMemory?: boolean;
}): RecoveryAction {
  const { lifecycleEnabled, status, hasPlaintextInMemory } = input;

  if (!isNonTerminalStatus(status)) {
    return { action: 'none' };
  }

  // Drain / recovery de activas permitido aunque flag off.
  if (!canRecoverOrAuthActiveRotation(lifecycleEnabled, status)) {
    return { action: 'none' };
  }

  switch (status) {
    case 'pending_delivery':
      // Sin plaintext no se puede reprepare; caller debe abortar intento.
      return hasPlaintextInMemory
        ? { action: 're_publish_prepare' }
        : { action: 'abort_pre_saved' };
    case 'pending_device_save':
      return hasPlaintextInMemory
        ? { action: 're_publish_prepare' }
        : { action: 'abort_pre_saved' };
    case 'pending_broker_cutover':
    case 'pending_proof':
      return { action: 're_publish_commit' };
    case 'pending_finalize':
      return { action: 're_publish_finalize' };
    default:
      return { action: 'none' };
  }
}

/** ¿Se debe omitir mutación de boot cuando no hay trabajo? */
export function shouldSkipBootMutation(input: {
  lifecycleEnabled: boolean;
  hasNonTerminalRotations: boolean;
}): boolean {
  if (input.hasNonTerminalRotations) return false;
  return input.lifecycleEnabled !== true;
}
