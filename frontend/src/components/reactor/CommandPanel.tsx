'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { sendCommand } from '@/lib/reactor';
import { useToast } from '@/context/ToastContext';

interface Props {
  deviceId: string;
  disabled?: boolean;
}

export function CommandPanel({ deviceId, disabled }: Props) {
  const { success, error } = useToast();
  const [loading, setLoading] = useState<string | null>(null);

  async function handleCommand(command: string) {
    setLoading(command);
    const result = await sendCommand(deviceId, command);
    if ('error' in result) {
      error(`Error al enviar comando: ${result.error.message}`);
    } else {
      success(`Comando "${command}" enviado`);
    }
    setLoading(null);
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="primary"
        size="sm"
        onClick={() => handleCommand('start')}
        isLoading={loading === 'start'}
        disabled={!!disabled || !!loading}
      >
        Iniciar proceso
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => handleCommand('stop')}
        isLoading={loading === 'stop'}
        disabled={!!disabled || !!loading}
      >
        Detener
      </Button>
      <Button
        variant="destructive"
        size="sm"
        onClick={() => handleCommand('emergency_stop')}
        isLoading={loading === 'emergency_stop'}
        disabled={!!disabled || !!loading}
      >
        Paro de emergencia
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
    </div>
  );
}
