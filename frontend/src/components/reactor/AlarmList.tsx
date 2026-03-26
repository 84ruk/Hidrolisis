'use client';

import type { Alarm } from '@/lib/reactor';
import { Button } from '@/components/ui/Button';

const ALARM_TYPE_LABELS: Record<string, string> = {
  TEMP_SENSOR_FAIL: 'Fallo sensor temperatura',
  TEMP_OVER_LIMIT: 'Temperatura sobre límite',
  PH_SENSOR_FAIL: 'Fallo sensor pH',
  PH_DOSE_LIMIT: 'Límite de dosis pH',
  TANK_EMPTY: 'Tanque corrector vacío',
  EMERGENCY_STOP: 'Paro de emergencia',
  RESTART_DURING_PROCESS: 'Reinicio durante proceso',
  GENERIC: 'Alarma genérica',
};

interface Props {
  alarms: Alarm[];
  onResolve?: (id: string) => void;
  resolving?: string | null;
}

export function AlarmList({ alarms, onResolve, resolving }: Props) {
  if (alarms.length === 0) {
    return <p className="py-4 text-center text-sm text-slate-400">Sin alarmas activas</p>;
  }

  return (
    <ul className="divide-y divide-slate-100">
      {alarms.map((alarm) => (
        <li key={alarm.id} className="flex items-start justify-between gap-4 py-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex h-2 w-2 flex-shrink-0 rounded-full ${alarm.severity === 'CRITICAL' ? 'bg-red-500' : 'bg-yellow-400'}`}
              />
              <span className="text-sm font-medium text-slate-800 truncate">
                {ALARM_TYPE_LABELS[alarm.type] ?? alarm.type}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500 truncate">{alarm.message}</p>
            <p className="mt-0.5 text-xs text-slate-400">
              {new Date(alarm.createdAt).toLocaleString('es-MX')}
            </p>
          </div>
          {onResolve && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onResolve(alarm.id)}
              isLoading={resolving === alarm.id}
            >
              Resolver
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
