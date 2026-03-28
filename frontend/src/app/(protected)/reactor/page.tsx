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
      getLots(),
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
      setRunningLots(lotsRes.data.filter((l) => l.status === 'RUNNING'));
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
        <Spinner className="h-8 w-8" />
      </div>
    );
  }

  const deviceOptions = devices.length > 0 ? devices : [DEFAULT_DEVICE];
  const currentDeviceId = devices.includes(selectedDeviceId) ? selectedDeviceId : deviceOptions[0];

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      {/* Header + selector de reactor */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Reactor · Dashboard</h1>
            <p className="text-sm text-slate-500">Estado en tiempo real por reactor</p>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="reactor-select" className="text-sm font-medium text-slate-600">
              Reactor:
            </label>
            <select
              id="reactor-select"
              value={currentDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              {deviceOptions.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </div>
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

      {fetchError && (
        <Alert variant="warning" className="mb-4">{fetchError}</Alert>
      )}

      {/* Lote en curso: indica si hay proceso activo */}
      {runningLots.length > 0 && (
        <Alert variant="info" className="mb-4">
          <span className="font-medium">Lote(s) en curso:</span>{' '}
          {runningLots.map((lot) => (
            <Link
              key={lot.id}
              href={`/reactor/lots/${lot.id}`}
              className="ml-1 underline after:content-[','] last:after:content-['']"
            >
              {lot.recipe?.name ?? lot.id}
            </Link>
          ))}
          {' — '}
          <Link href="/reactor/lots" className="underline">Ver todos</Link>
        </Alert>
      )}

      {/* Estado en tiempo real del reactor seleccionado */}
      <section className="mb-6">
        <ReactorStatus latest={latest} connected={connected} />
      </section>

      {/* Comandos */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Comandos</CardTitle>
        </CardHeader>
        <CardContent>
          <CommandPanel deviceId={currentDeviceId} disabled={!canManage} />
          {!canManage && (
            <p className="mt-3 text-xs text-slate-500">
              Solo operadores autorizados pueden enviar comandos operativos.
            </p>
          )}
        </CardContent>
      </Card>

      {/* Gráfico telemetría */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Telemetría en tiempo real</CardTitle>
        </CardHeader>
        <CardContent>
          <TelemetryChart readings={readings} />
        </CardContent>
      </Card>

      {/* Alarmas activas */}
      <Card>
        <CardHeader>
          <CardTitle>
            Alarmas activas
            {allAlarms.length > 0 && (
              <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-600">
                {allAlarms.length}
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <AlarmList
            alarms={allAlarms}
            onResolve={canManage ? handleResolve : undefined}
            resolving={canManage ? resolvingId : null}
          />
          {!canManage && allAlarms.length > 0 && (
            <p className="mt-3 text-xs text-slate-500">
              Solo operadores autorizados pueden resolver alarmas.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
