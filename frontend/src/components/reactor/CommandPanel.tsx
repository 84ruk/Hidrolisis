'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { sendCommand } from '@/lib/reactor';
import { useToast } from '@/context/ToastContext';

const STOP_PENDING_TIMEOUT_MS = 5_000;

type StopPending = {
  deviceId: string;
  deadlineMs: number;
  sawNonIdleAfterPending: boolean;
};

interface Props {
  deviceId: string;
  disabled?: boolean;
  /** Estado actual del reactor (p.ej. IDLE, STABILIZE). */
  reactorState?: string | null;
}

export function CommandPanel({ deviceId, disabled, reactorState }: Props) {
  const { success, error, warning } = useToast();
  const [loading, setLoading] = useState<string | null>(null);
  const [stopSubmitting, setStopSubmitting] = useState(false);
  const [stopPending, setStopPending] = useState<StopPending | null>(null);
  const [confirmEmergency, setConfirmEmergency] = useState(false);

  const state = (reactorState ?? 'IDLE').toUpperCase();
  const isIdle = state === 'IDLE' || state === 'COMPLETE';
  const isRunning = !isIdle;
  const mountedRef = useRef(true);
  const deviceIdRef = useRef(deviceId);
  const stateRef = useRef(state);
  const stopRequestInFlightRef = useRef(false);
  const stopPendingRef = useRef<StopPending | null>(null);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  deviceIdRef.current = deviceId;
  stateRef.current = state;

  const clearStopTimer = useCallback(() => {
    if (stopTimerRef.current !== null) {
      clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
  }, []);

  const updateStopPending = useCallback((next: StopPending | null) => {
    stopPendingRef.current = next;
    setStopPending(next);
  }, []);

  const clearStopPending = useCallback(
    (pendingDeviceId?: string) => {
      if (
        pendingDeviceId &&
        stopPendingRef.current?.deviceId !== pendingDeviceId
      ) {
        return;
      }
      clearStopTimer();
      updateStopPending(null);
    },
    [clearStopTimer, updateStopPending],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearStopTimer();
    };
  }, [clearStopTimer]);

  useEffect(() => {
    const pending = stopPendingRef.current;
    if (!pending || pending.deviceId !== deviceId) return;

    if (state !== 'IDLE') {
      if (!pending.sawNonIdleAfterPending) {
        updateStopPending({ ...pending, sawNonIdleAfterPending: true });
      }
      return;
    }

    if (pending.sawNonIdleAfterPending) {
      clearStopPending(deviceId);
    }
  }, [clearStopPending, deviceId, state, stopPending, updateStopPending]);

  useEffect(() => {
    clearStopTimer();

    if (!stopPending || stopPending.deviceId !== deviceId) return;

    const releaseForRetry = () => {
      if (!mountedRef.current) return;
      warning(
        'No se confirmó el estado IDLE. Puedes reintentar Detener.',
      );
      clearStopPending(stopPending.deviceId);
    };
    const remainingMs = stopPending.deadlineMs - Date.now();
    if (remainingMs <= 0) {
      releaseForRetry();
      return;
    }

    stopTimerRef.current = setTimeout(releaseForRetry, remainingMs);
    return clearStopTimer;
  }, [clearStopPending, clearStopTimer, deviceId, stopPending, warning]);

  async function handleCommand(command: string, payload?: Record<string, unknown>) {
    setLoading(command);
    const result = await sendCommand(deviceId, command, payload);
    if ('error' in result) {
      error(`Error al enviar comando: ${result.error.message}`);
    } else {
      success(`Comando "${command}" enviado`);
    }
    setLoading(null);
  }

  async function handleStop() {
    if (
      stopRequestInFlightRef.current ||
      stopPendingRef.current?.deviceId === deviceId
    ) {
      return;
    }

    const requestedDeviceId = deviceId;
    stopRequestInFlightRef.current = true;
    setStopSubmitting(true);

    try {
      const result = await sendCommand(requestedDeviceId, 'stop', undefined);
      if (!mountedRef.current) return;

      if ('error' in result) {
        error(`Error al enviar comando: ${result.error.message}`);
        return;
      }

      const currentState =
        deviceIdRef.current === requestedDeviceId ? stateRef.current : null;
      updateStopPending({
        deviceId: requestedDeviceId,
        deadlineMs: Date.now() + STOP_PENDING_TIMEOUT_MS,
        sawNonIdleAfterPending: currentState !== null && currentState !== 'IDLE',
      });
      success('Comando "stop" enviado');
    } finally {
      stopRequestInFlightRef.current = false;
      if (mountedRef.current) {
        setStopSubmitting(false);
      }
    }
  }

  async function handleConfirmEmergencyStop() {
    setConfirmEmergency(false);
    await handleCommand('emergency_stop');
  }

  const stopPendingForCurrentDevice = stopPending?.deviceId === deviceId;
  const normalCommandBusy =
    !!loading || stopSubmitting || stopPendingForCurrentDevice;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {/* Comandos de flujo normal */}
        <Button
          variant="primary"
          size="sm"
          onClick={() => handleCommand('start')}
          isLoading={loading === 'start'}
          disabled={!!disabled || normalCommandBusy}
          title={
            isRunning
              ? 'Hay un proceso activo: se detendrá y reiniciará'
              : 'Iniciar proceso desde IDLE'
          }
        >
          {isRunning ? 'Reiniciar proceso' : 'Iniciar proceso'}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void handleStop()}
          isLoading={stopSubmitting}
          disabled={!!disabled || normalCommandBusy || isIdle}
        >
          Detener
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => handleCommand('manual_mode')}
          isLoading={loading === 'manual_mode'}
          disabled={!!disabled || normalCommandBusy}
        >
          Modo manual
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            handleCommand('test_relay', { channel: 'both', ms: 1200, sweep: true })
          }
          isLoading={loading === 'test_relay'}
          disabled={!!disabled || normalCommandBusy}
          title="Pulso GPIO12/13 + barrido HIGH/LOW (escucha el click del relé)"
        >
          Probar relés
        </Button>

        {/* Separador visual antes de la acción destructiva */}
        <span className="mx-2 h-5 w-px bg-[var(--card-border-strong)]" aria-hidden />

        {/* Paro de emergencia — separado visualmente */}
        <Button
          variant="destructive"
          size="sm"
          onClick={() => setConfirmEmergency(true)}
          isLoading={loading === 'emergency_stop'}
          disabled={!!disabled || loading === 'emergency_stop'}
        >
          Paro de emergencia
        </Button>
      </div>

      {/* Modal de confirmación */}
      <Modal
        open={confirmEmergency}
        onClose={() => setConfirmEmergency(false)}
        title="Confirmar paro de emergencia"
      >
        <div className="space-y-3">
          <p className="font-mono text-xs text-[var(--foreground-secondary)]">
            Reactor:{' '}
            <span className="font-semibold text-[var(--foreground)]">{deviceId}</span>
          </p>
          <p className="text-sm text-[var(--foreground-secondary)]">
            Esta acción detendrá inmediatamente el proceso activo. El reactor debe
            reiniciarse manualmente antes de reanudar operaciones.
          </p>
          <p className="font-mono text-xs font-semibold text-[var(--status-critical)]">
            Esta acción no puede deshacerse.
          </p>
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setConfirmEmergency(false)}
          >
            Cancelar
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => void handleConfirmEmergencyStop()}
            isLoading={loading === 'emergency_stop'}
          >
            Confirmar paro
          </Button>
        </div>
      </Modal>
    </>
  );
}
