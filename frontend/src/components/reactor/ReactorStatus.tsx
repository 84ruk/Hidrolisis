'use client';

import type { ReactorState, TelemetryReading } from '@/lib/reactor';

const STATE_LABELS: Record<ReactorState, string> = {
  IDLE:         'Inactivo',
  PRECHECK:     'Verificación',
  PREHEAT:      'Precalentando',
  STABILIZE:    'Estabilizando',
  REACTION:     'Reacción',
  INACTIVATION: 'Inactivación',
  COMPLETE:     'Completado',
  ALARM:        'ALARMA',
  MANUAL:       'Manual',
};

/* Color del acento superior de la tarjeta según estado */
const STATE_TOP_COLOR: Record<ReactorState, string> = {
  IDLE:         'bg-[var(--status-idle)]',
  PRECHECK:     'bg-blue-600',
  PREHEAT:      'bg-orange-500',
  STABILIZE:    'bg-yellow-500',
  REACTION:     'bg-[var(--status-ok)]',
  INACTIVATION: 'bg-purple-600',
  COMPLETE:     'bg-[var(--accent)]',
  ALARM:        'bg-[var(--status-critical)]',
  MANUAL:       'bg-indigo-600',
};

/* Color del texto del valor de estado */
const STATE_TEXT: Record<ReactorState, string> = {
  IDLE:         'text-[var(--foreground-muted)]',
  PRECHECK:     'text-blue-700',
  PREHEAT:      'text-orange-700',
  STABILIZE:    'text-yellow-700',
  REACTION:     'text-[var(--status-ok)]',
  INACTIVATION: 'text-purple-700',
  COMPLETE:     'text-[var(--accent)]',
  ALARM:        'text-[var(--status-critical)]',
  MANUAL:       'text-indigo-700',
};

interface Props {
  latest: TelemetryReading | null;
  connected: boolean;
}

/* Punto de estado operativo con glow */
function StatusDot({ on, color, glow }: { on: boolean; color: string; glow: string }) {
  return (
    <span
      className={`inline-block h-1.5 w-1.5 flex-shrink-0 rounded-full transition-all ${
        on ? `${color}` : 'bg-[var(--status-idle)]'
      }`}
      style={on ? { boxShadow: `0 0 6px ${glow}` } : undefined}
    />
  );
}

/* Tarjeta de métrica individual */
function MetricCard({
  label,
  accentClass,
  children,
  isAlarm = false,
}: {
  label: string;
  accentClass: string;
  children: React.ReactNode;
  isAlarm?: boolean;
}) {
  return (
    <div
      className={`relative flex flex-col border border-[var(--card-border)] bg-[var(--card)] p-4 ${
        isAlarm ? 'border-[var(--status-critical)]/40' : ''
      }`}
      style={{ borderRadius: 'var(--radius)' }}
    >
      {/* Línea de acento superior — identidad de estado */}
      <div className={`absolute inset-x-0 top-0 h-0.5 ${accentClass} ${isAlarm ? 'animate-status-pulse' : ''}`}
           style={{ borderRadius: 'var(--radius) var(--radius) 0 0' }} />

      {/* Label standar */}
      <p className="text-sm font-medium text-[var(--foreground-muted)]">
        {label}
      </p>

      <div className="mt-2 flex-1">{children}</div>
    </div>
  );
}

export function ReactorStatus({ latest, connected }: Props) {
  const state = latest?.reactorState ?? 'IDLE';
  const isAlarm = state === 'ALARM';

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {/* ── Estado del proceso ── */}
      <MetricCard label="Estado" accentClass={STATE_TOP_COLOR[state]} isAlarm={isAlarm}>
        <p
          className={`text-2xl font-bold tracking-tight leading-tight ${STATE_TEXT[state]} ${
            isAlarm ? 'animate-status-pulse' : ''
          }`}
        >
          {STATE_LABELS[state]}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <StatusDot
            on={connected}
            color="bg-[var(--status-ok)]"
            glow="var(--status-ok-glow)"
          />
          <span className="font-mono text-[10px] text-[var(--foreground-muted)]">
            {connected ? 'EN LÍNEA' : 'SIN SEÑAL'}
          </span>
        </div>
      </MetricCard>

      {/* ── Temperatura ── */}
      <MetricCard
        label="Temperatura"
        accentClass={latest?.heaterOn ? 'bg-orange-500' : 'bg-[var(--status-idle)]'}
      >
        <div className="flex items-baseline gap-1">
          <span className="font-mono text-3xl font-semibold tabular-nums leading-none text-[var(--foreground)]">
            {latest?.tempC != null ? latest.tempC.toFixed(1) : '—'}
          </span>
          {latest?.tempC != null && (
            <span className="font-mono text-sm text-[var(--foreground-secondary)]">°C</span>
          )}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <StatusDot
            on={!!latest?.heaterOn}
            color="bg-orange-500"
            glow="rgba(249,115,22,0.2)"
          />
          <span className="font-mono text-[10px] text-[var(--foreground-muted)]">
            {latest?.heaterOn ? 'CALENTADOR ON' : 'CALENTADOR OFF'}
          </span>
        </div>
      </MetricCard>

      {/* ── pH ── */}
      <MetricCard
        label="pH"
        accentClass={latest?.pumpActive ? 'bg-[var(--accent)]' : 'bg-[var(--status-idle)]'}
      >
        <div className="flex items-baseline gap-1">
          <span className="font-mono text-3xl font-semibold tabular-nums leading-none text-[var(--foreground)]">
            {latest?.pH != null ? latest.pH.toFixed(2) : '—'}
          </span>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <StatusDot
            on={!!latest?.pumpActive}
            color="bg-[var(--accent)]"
            glow="var(--status-info-glow)"
          />
          <span className="font-mono text-[10px] text-[var(--foreground-muted)]">
            {latest?.pumpActive ? 'BOMBA ON' : 'BOMBA OFF'}
          </span>
        </div>
      </MetricCard>

      {/* ── Última lectura ── */}
      <MetricCard label="Última lectura" accentClass="bg-[var(--status-idle)]">
        <p className="font-mono text-lg font-semibold tabular-nums leading-tight text-[var(--foreground)]">
          {latest ? new Date(latest.timestamp).toLocaleTimeString('es-MX') : '—'}
        </p>
        <p className="mt-1 font-mono text-xs text-[var(--foreground-secondary)]">
          {latest
            ? new Date(latest.timestamp).toLocaleDateString('es-MX', {
                day: '2-digit',
                month: '2-digit',
                year: 'numeric',
              })
            : 'Sin datos'}
        </p>
      </MetricCard>
    </div>
  );
}
