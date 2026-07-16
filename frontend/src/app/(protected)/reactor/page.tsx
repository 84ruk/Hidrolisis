'use client';

import { useEffect, useState, useCallback } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Spinner } from '@/components/ui/Spinner';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import Link from 'next/link';
import { ReactorStatus } from '@/components/reactor/ReactorStatus';
import { TelemetryChart } from '@/components/reactor/TelemetryChart';
import { AlarmList } from '@/components/reactor/AlarmList';
import { CommandPanel } from '@/components/reactor/CommandPanel';
import { useTelemetry } from '@/hooks/useTelemetry';
import { getDevices, getTelemetry, getAlarms, getLots, resolveAlarm } from '@/lib/reactor';
import type { TelemetryReading, Alarm, Lot } from '@/lib/reactor';
import { useToast } from '@/context/ToastContext';
import { useAuth } from '@/hooks/useAuth';
import { canOperateReactor } from '@/lib/roles';

const DEFAULT_DEVICE = process.env.NEXT_PUBLIC_REACTOR_DEVICE_ID ?? 'reactor-001';

export default function ReactorDashboardPage() {
  const [devices, setDevices] = useState<string[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(DEFAULT_DEVICE);
  const [initialReadings, setInitialReadings] = useState<TelemetryReading[]>([]);
  const [serverAlarms, setServerAlarms] = useState<Alarm[]>([]);
  const [runningLots, setRunningLots] = useState<Lot[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [initialSyncKey, setInitialSyncKey] = useState(0);
  const { error: toastError, success } = useToast();
  const { user } = useAuth();
  const canManage = user ? canOperateReactor(user.role) : false;

  const { readings, latest, alarms: wsAlarms, connected } = useTelemetry(
    initialReadings,
    selectedDeviceId,
    initialSyncKey,
  );

  const allAlarms = [
    ...wsAlarms.filter((wa) => !serverAlarms.some((sa) => sa.id === wa.id)),
    ...serverAlarms,
  ];

  const loadInitial = useCallback(async (deviceId: string) => {
    const [telRes, alarmRes, lotsRes] = await Promise.all([
      getTelemetry({ deviceId, limit: 60 }),
      getAlarms(deviceId),
      getLots({ status: 'RUNNING', limit: 100 }),
    ]);
    if ('error' in telRes || 'error' in alarmRes) {
      setFetchError('No se pudo cargar la telemetría. ¿Está el backend corriendo?');
      setInitialReadings([]);
      setServerAlarms([]);
    } else {
      setFetchError(null);
      setInitialReadings(telRes.data);
      setServerAlarms(alarmRes.data);
    }
    if (!('error' in lotsRes)) {
      setRunningLots(lotsRes.data.data);
    }
    setLoading(false);
    setInitialSyncKey((k) => k + 1);
  }, []);

  useEffect(() => {
    async function loadDevices() {
      const res = await getDevices();
      if (!('error' in res) && res.data.length > 0) {
        setDevices(res.data);
        setSelectedDeviceId((prev) =>
          res.data.includes(prev) ? prev : res.data[0],
        );
      } else {
        setDevices([DEFAULT_DEVICE]);
      }
    }
    loadDevices();
  }, []);

  useEffect(() => {
    setLoading(true);
    loadInitial(selectedDeviceId);
  }, [selectedDeviceId, loadInitial]);

  async function handleResolve(id: string) {
    setResolvingId(id);
    const result = await resolveAlarm(id);
    if ('error' in result) {
      toastError('No se pudo resolver la alarma');
    } else {
      setServerAlarms((prev) => prev.filter((a) => a.id !== id));
      success('Alarma resuelta');
    }
    setResolvingId(null);
  }

  if (loading && initialReadings.length === 0) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Spinner className="h-8 w-8 text-[var(--accent)]" />
      </div>
    );
  }

  const deviceOptions = devices.length > 0 ? devices : [DEFAULT_DEVICE];
  const currentDeviceId = devices.includes(selectedDeviceId) ? selectedDeviceId : deviceOptions[0];

  return (
    <div className="space-y-4">
      {/* ── Header ── */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-[var(--accent)]">
            Sistema de control
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--foreground)]">
            Reactor · Dashboard
          </h1>
        </div>

        {/* Selector de reactor + acciones */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label
              htmlFor="reactor-select"
              className="text-sm font-medium text-[var(--foreground-muted)]"
            >
              Reactor
            </label>
            <select
              id="reactor-select"
              value={currentDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              className="border border-[var(--card-border-strong)] bg-[var(--surface-raised)] px-3 py-1.5 text-sm font-medium shadow-sm transition-shadow text-[var(--foreground)]"
              style={{ borderRadius: 'var(--radius)' }}
            >
              {deviceOptions.map((id) => (
                <option key={id} value={id}>{id}</option>
              ))}
            </select>
          </div>

          <div className="flex gap-2">
            <Link href="/reactor/recipes">
              <Button variant="outline" size="sm">Recetas</Button>
            </Link>
            <Link href="/reactor/lots">
              <Button variant="outline" size="sm">Lotes</Button>
            </Link>
          </div>
        </div>
      </div>

      {/* ── Alertas de sistema ── */}
      {fetchError && <Alert variant="warning">{fetchError}</Alert>}
      {runningLots.length > 0 && (
        <Alert variant="info">
          <span className="font-semibold">Lote(s) en curso:</span>{' '}
          {runningLots.map((lot) => (
            <Link
              key={lot.id}
              href={`/reactor/lots/${lot.id}`}
              className="ml-1 underline decoration-[var(--accent)] underline-offset-2 after:content-[','] last:after:content-['']"
            >
              {lot.recipe?.name ?? lot.id}
            </Link>
          ))}
          {' — '}
          <Link href="/reactor/lots" className="underline decoration-[var(--accent)] underline-offset-2">
            Ver todos
          </Link>
        </Alert>
      )}

      {/* ── Estado en tiempo real ── */}
      <ReactorStatus latest={latest} connected={connected} />

      {/* ── Comandos ── */}
      <Card>
        <CardHeader>
          <CardTitle>Comandos operativos</CardTitle>
        </CardHeader>
        <CardContent>
          <CommandPanel
            deviceId={currentDeviceId}
            disabled={!canManage}
            reactorState={latest?.reactorState}
          />
          {canManage && latest?.reactorState && latest.reactorState !== 'IDLE' && latest.reactorState !== 'COMPLETE' && (
            <p className="mt-3 text-sm text-[var(--foreground-muted)]">
              Proceso en curso ({latest.reactorState}). Usa <strong>Detener</strong> para volver a Idle,
              o <strong>Reiniciar proceso</strong> para arrancar de nuevo.
            </p>
          )}
          {!canManage && (
            <p className="mt-3 text-sm text-[var(--foreground-muted)]">
              Solo operadores autorizados pueden enviar comandos
            </p>
          )}
        </CardContent>
      </Card>

      {/* ── Telemetría ── */}
      <Card>
        <CardHeader>
          <CardTitle>Telemetría en tiempo real</CardTitle>
        </CardHeader>
        <CardContent className="px-2 py-4">
          <TelemetryChart readings={readings} />
        </CardContent>
      </Card>

      {/* ── Alarmas ── */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>Alarmas activas</CardTitle>
            {allAlarms.length > 0 && (
              <span
                className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-bold text-red-700"
              >
                {allAlarms.length} Activa{allAlarms.length !== 1 ? 's' : ''}
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <AlarmList
            alarms={allAlarms}
            onResolve={canManage ? handleResolve : undefined}
            resolving={canManage ? resolvingId : null}
          />
          {!canManage && allAlarms.length > 0 && (
            <p className="px-4 pb-3 text-sm text-[var(--foreground-muted)]">
              Solo operadores autorizados pueden resolver alarmas
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
