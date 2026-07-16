'use client';

import type { Alarm, AlarmSeverity } from '@/lib/reactor';
import { Button } from '@/components/ui/Button';

const ALARM_TYPE_LABELS: Record<string, string> = {
  TEMP_SENSOR_FAIL:      'Fallo sensor temperatura',
  TEMP_OVER_LIMIT:       'Temperatura sobre límite',
  PH_SENSOR_FAIL:        'Fallo sensor pH',
  PH_DOSE_LIMIT:         'Límite de dosis pH',
  TANK_EMPTY:            'Tanque corrector vacío',
  EMERGENCY_STOP:        'Paro de emergencia',
  RESTART_DURING_PROCESS:'Reinicio durante proceso',
  GENERIC:               'Alarma genérica',
};

const SEVERITY_CONFIG: Record<AlarmSeverity, {
  dot: string;
  glow: string;
  badge: string;
  rowBg: string;
  label: string;
}> = {
  CRITICAL: {
    dot:   'bg-[var(--status-critical)]',
    glow:  'var(--status-critical-glow)',
    badge: 'border border-[var(--status-critical)]/40 bg-[var(--status-critical)]/10 text-[var(--status-critical)]',
    rowBg: 'border-l-2 border-l-[var(--status-critical)] bg-[var(--status-critical)]/5',
    label: 'CRÍTICA',
  },
  WARNING: {
    dot:   'bg-[var(--status-warn)]',
    glow:  'var(--status-warn-glow)',
    badge: 'border border-[var(--status-warn)]/40 bg-[var(--status-warn)]/10 text-[var(--status-warn)]',
    rowBg: 'border-l-2 border-l-[var(--status-warn)] bg-[var(--status-warn)]/5',
    label: 'ADVERTENCIA',
  },
};

interface Props {
  alarms: Alarm[];
  onResolve?: (id: string) => void;
  resolving?: string | null;
}

export function AlarmList({ alarms, onResolve, resolving }: Props) {
  if (alarms.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-8">
        <span className="font-mono text-xs uppercase tracking-widest text-[var(--foreground-muted)]">
          Sin alarmas activas
        </span>
      </div>
    );
  }

  return (
    <ul className="divide-y divide-[var(--card-border)]">
      {alarms.map((alarm) => {
        const cfg = SEVERITY_CONFIG[alarm.severity];
        return (
          <li
            key={alarm.id}
            className={`flex items-start justify-between gap-4 px-4 py-3 ${cfg.rowBg}`}
          >
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                {/* Dot con glow */}
                <span
                  className={`inline-block h-2 w-2 flex-shrink-0 rounded-full ${cfg.dot}`}
                  style={{ boxShadow: `0 0 6px ${cfg.glow}` }}
                />
                {/* Badge de severidad */}
                <span className={`inline-flex items-center px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-widest ${cfg.badge}`}
                      style={{ borderRadius: 'var(--radius-sm)' }}>
                  {cfg.label}
                </span>
                {/* Tipo de alarma */}
                <span className="font-mono text-xs font-semibold text-[var(--foreground)] truncate">
                  {ALARM_TYPE_LABELS[alarm.type] ?? alarm.type}
                </span>
              </div>
              <p className="mt-1 font-mono text-xs text-[var(--foreground-secondary)] truncate">
                {alarm.message}
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-[var(--foreground-muted)]">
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
        );
      })}
    </ul>
  );
}
