'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { sendCommand } from '@/lib/reactor';
import { useToast } from '@/context/ToastContext';

interface Props {
  deviceId: string;
  disabled?: boolean;
  /** Estado actual del reactor (p.ej. IDLE, STABILIZE). */
  reactorState?: string | null;
}

export function CommandPanel({ deviceId, disabled, reactorState }: Props) {
  const { success, error } = useToast();
  const [loading, setLoading] = useState<string | null>(null);
  const [confirmEmergency, setConfirmEmergency] = useState(false);

  const state = (reactorState ?? 'IDLE').toUpperCase();
  const isIdle = state === 'IDLE' || state === 'COMPLETE';
  const isRunning = !isIdle;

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

  async function handleConfirmEmergencyStop() {
    setConfirmEmergency(false);
    await handleCommand('emergency_stop');
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {/* Comandos de flujo normal */}
        <Button
          variant="primary"
          size="sm"
          onClick={() => handleCommand('start')}
          isLoading={loading === 'start'}
          disabled={!!disabled || !!loading}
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
          onClick={() => handleCommand('stop')}
          isLoading={loading === 'stop'}
          disabled={!!disabled || !!loading || isIdle}
        >
          Detener
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => handleCommand('manual_mode')}
          isLoading={loading === 'manual_mode'}
          disabled={!!disabled || !!loading}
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
          disabled={!!disabled || !!loading}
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
          disabled={!!disabled || !!loading}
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
