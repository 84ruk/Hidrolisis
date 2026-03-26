'use client';

import type { ReactorState, TelemetryReading } from '@/lib/reactor';

const STATE_LABELS: Record<ReactorState, string> = {
  IDLE: 'Inactivo',
  PRECHECK: 'Verificación',
  PREHEAT: 'Precalentando',
  STABILIZE: 'Estabilizando',
  REACTION: 'Reacción',
  INACTIVATION: 'Inactivación',
  COMPLETE: 'Completado',
  ALARM: 'ALARMA',
  MANUAL: 'Manual',
};

const STATE_COLORS: Record<ReactorState, string> = {
  IDLE: 'bg-slate-100 text-slate-600',
  PRECHECK: 'bg-blue-100 text-blue-700',
  PREHEAT: 'bg-orange-100 text-orange-700',
  STABILIZE: 'bg-yellow-100 text-yellow-700',
  REACTION: 'bg-green-100 text-green-700',
  INACTIVATION: 'bg-purple-100 text-purple-700',
  COMPLETE: 'bg-emerald-100 text-emerald-700',
  ALARM: 'bg-red-100 text-red-700 animate-pulse',
  MANUAL: 'bg-indigo-100 text-indigo-700',
};

interface Props {
  latest: TelemetryReading | null;
  connected: boolean;
}

export function ReactorStatus({ latest, connected }: Props) {
  const state = latest?.reactorState ?? 'IDLE';

  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
      {/* Estado */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <p className="mb-1 text-xs font-medium text-slate-500">Estado</p>
        <span className={`inline-flex rounded-full px-3 py-1 text-sm font-semibold ${STATE_COLORS[state]}`}>
          {STATE_LABELS[state]}
        </span>
        <div className="mt-2 flex items-center gap-1.5">
          <span className={`h-2 w-2 rounded-full ${connected ? 'bg-green-500' : 'bg-slate-300'}`} />
          <span className="text-xs text-slate-400">{connected ? 'Conectado' : 'Sin señal'}</span>
        </div>
      </div>

      {/* Temperatura */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <p className="mb-1 text-xs font-medium text-slate-500">Temperatura</p>
        <p className="text-2xl font-bold text-slate-800">
          {latest?.tempC != null ? `${latest.tempC.toFixed(1)} °C` : '—'}
        </p>
        <div className="mt-1 flex items-center gap-1.5">
          <span className={`h-2 w-2 rounded-full ${latest?.heaterOn ? 'bg-orange-400' : 'bg-slate-200'}`} />
          <span className="text-xs text-slate-400">{latest?.heaterOn ? 'Calentador ON' : 'Calentador OFF'}</span>
        </div>
      </div>

      {/* pH */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <p className="mb-1 text-xs font-medium text-slate-500">pH</p>
        <p className="text-2xl font-bold text-slate-800">
          {latest?.pH != null ? latest.pH.toFixed(2) : '—'}
        </p>
        <div className="mt-1 flex items-center gap-1.5">
          <span className={`h-2 w-2 rounded-full ${latest?.pumpActive ? 'bg-blue-400' : 'bg-slate-200'}`} />
          <span className="text-xs text-slate-400">{latest?.pumpActive ? 'Bomba ON' : 'Bomba OFF'}</span>
        </div>
      </div>

      {/* Última lectura */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <p className="mb-1 text-xs font-medium text-slate-500">Última lectura</p>
        <p className="text-sm font-medium text-slate-700">
          {latest ? new Date(latest.timestamp).toLocaleTimeString('es-MX') : '—'}
        </p>
        <p className="mt-1 text-xs text-slate-400">
          {latest ? new Date(latest.timestamp).toLocaleDateString('es-MX') : 'Sin datos'}
        </p>
      </div>
    </div>
  );
}
