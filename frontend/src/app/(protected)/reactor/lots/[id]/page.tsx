'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { Alert } from '@/components/ui/Alert';
import { TelemetryChart } from '@/components/reactor/TelemetryChart';
import { AlarmList } from '@/components/reactor/AlarmList';
import { getLot, updateLotStatus, resolveAlarm, type Lot, type TelemetryReading, type Alarm } from '@/lib/reactor';
import { useToast } from '@/context/ToastContext';
import { useAuth } from '@/hooks/useAuth';
import { canOperateReactor } from '@/lib/roles';

const STATUS_LABELS: Record<string, string> = {
  IDLE: 'Inactivo', RUNNING: 'En proceso', COMPLETED: 'Completado', ABORTED: 'Abortado',
};
const STATUS_VARIANT: Record<string, 'default' | 'success' | 'warning' | 'destructive'> = {
  IDLE: 'default', RUNNING: 'warning', COMPLETED: 'success', ABORTED: 'destructive',
};

export default function LotDetailPage() {
  const params = useParams();
  const id = params?.id as string;

  const [lot, setLot] = useState<Lot & { telemetry: TelemetryReading[]; alarms: Alarm[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [updatingStatus, setUpdatingStatus] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const { success, error: toastError } = useToast();
  const { user } = useAuth();
  const canManage = user ? canOperateReactor(user.role) : false;

  useEffect(() => {
    async function load() {
      const res = await getLot(id);
      if ('error' in res) {
        setFetchError('Lote no encontrado');
      } else {
        setLot(res.data);
      }
      setLoading(false);
    }
    load();
  }, [id]);

  async function handleStatus(status: 'RUNNING' | 'COMPLETED' | 'ABORTED') {
    if (!lot) return;
    setUpdatingStatus(status);
    const result = await updateLotStatus(lot.id, status);
    if ('error' in result) {
      toastError(result.error.message);
    } else {
      setLot((prev) => prev ? { ...prev, ...result.data } : null);
      success(`Estado actualizado: ${STATUS_LABELS[status]}`);
    }
    setUpdatingStatus(null);
  }

  async function handleResolve(alarmId: string) {
    setResolvingId(alarmId);
    const result = await resolveAlarm(alarmId);
    if ('error' in result) {
      toastError('No se pudo resolver la alarma');
    } else {
      setLot((prev) => prev ? { ...prev, alarms: prev.alarms.filter((a) => a.id !== alarmId) } : null);
      success('Alarma resuelta');
    }
    setResolvingId(null);
  }

  if (loading) {
    return <div className="flex min-h-[60vh] items-center justify-center"><Spinner className="h-8 w-8" /></div>;
  }

  if (fetchError || !lot) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-6">
        <Alert variant="error">{fetchError ?? 'Lote no encontrado'}</Alert>
        <Link href="/reactor/lots" className="mt-4 inline-block text-sm text-[var(--primary)] hover:underline">← Volver a lotes</Link>
      </div>
    );
  }

  const activeAlarms = lot.alarms.filter((a) => !a.resolvedAt);

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Link href="/reactor/lots" className="text-sm text-slate-500 hover:text-slate-700">← Lotes</Link>
          </div>
          <h1 className="mt-1 text-xl font-bold text-slate-900">
            {lot.recipe.name} <span className="text-slate-400">v{lot.recipe.version}</span>
          </h1>
          <div className="mt-1 flex items-center gap-2">
            <Badge variant={STATUS_VARIANT[lot.status]}>{STATUS_LABELS[lot.status]}</Badge>
            <span className="text-xs text-slate-400">ID: {lot.id}</span>
          </div>
        </div>

        {/* Acciones de estado */}
        <div className="flex flex-wrap gap-2">
          {canManage ? (
            <>
              {lot.status === 'IDLE' && (
                <Button size="sm" onClick={() => handleStatus('RUNNING')} isLoading={updatingStatus === 'RUNNING'}>
                  Iniciar
                </Button>
              )}
              {lot.status === 'RUNNING' && (
                <>
                  <Button size="sm" variant="outline" onClick={() => handleStatus('COMPLETED')} isLoading={updatingStatus === 'COMPLETED'}>
                    Completar
                  </Button>
                  <Button size="sm" variant="destructive" onClick={() => handleStatus('ABORTED')} isLoading={updatingStatus === 'ABORTED'}>
                    Abortar
                  </Button>
                </>
              )}
            </>
          ) : (
            <span className="text-xs text-slate-500 self-center">
              Solo operadores autorizados pueden cambiar el estado del lote.
            </span>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Columna principal */}
        <div className="space-y-6 lg:col-span-2">
          {/* Gráfico telemetría del lote */}
          <Card>
            <CardHeader>
              <CardTitle>Telemetría del lote ({lot.telemetry.length} lecturas)</CardTitle>
            </CardHeader>
            <CardContent>
              <TelemetryChart readings={lot.telemetry} />
            </CardContent>
          </Card>

          {/* Alarmas */}
          <Card>
            <CardHeader>
              <CardTitle>
                Alarmas
                {activeAlarms.length > 0 && (
                  <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-600">
                    {activeAlarms.length}
                  </span>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent>
            <AlarmList
              alarms={activeAlarms}
              onResolve={canManage ? handleResolve : undefined}
              resolving={canManage ? resolvingId : null}
            />
            {!canManage && activeAlarms.length > 0 && (
              <p className="mt-3 text-xs text-slate-500">
                Solo operadores autorizados pueden resolver alarmas.
              </p>
            )}
          </CardContent>
        </Card>
        </div>

        {/* Sidebar — Receta */}
        <div className="space-y-4">
          <Card>
            <CardHeader><CardTitle>Receta aplicada</CardTitle></CardHeader>
            <CardContent>
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-slate-500">Nombre</dt>
                  <dd className="font-medium text-slate-800">{lot.recipe.name}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Versión</dt>
                  <dd className="font-medium text-slate-800">v{lot.recipe.version}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">T° objetivo</dt>
                  <dd className="font-medium text-slate-800">{lot.recipe.targetTempC} °C</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Rango pH</dt>
                  <dd className="font-medium text-slate-800">{lot.recipe.pHMin} – {lot.recipe.pHMax}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Duración</dt>
                  <dd className="font-medium text-slate-800">{lot.recipe.reactionDurationMin} min</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">T° inactivación</dt>
                  <dd className="font-medium text-slate-800">{lot.recipe.inactivationTempC} °C</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Inactivación</dt>
                  <dd className="font-medium text-slate-800">{lot.recipe.inactivationDurationMin} min</dd>
                </div>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Tiempos</CardTitle></CardHeader>
            <CardContent>
              <dl className="space-y-2 text-sm">
                <div>
                  <dt className="text-slate-500">Creado</dt>
                  <dd className="font-medium text-slate-800">{new Date(lot.createdAt).toLocaleString('es-MX')}</dd>
                </div>
                {lot.startedAt && (
                  <div>
                    <dt className="text-slate-500">Iniciado</dt>
                    <dd className="font-medium text-slate-800">{new Date(lot.startedAt).toLocaleString('es-MX')}</dd>
                  </div>
                )}
                {lot.completedAt && (
                  <div>
                    <dt className="text-slate-500">Finalizado</dt>
                    <dd className="font-medium text-slate-800">{new Date(lot.completedAt).toLocaleString('es-MX')}</dd>
                  </div>
                )}
                {lot.notes && (
                  <div>
                    <dt className="text-slate-500">Notas</dt>
                    <dd className="mt-1 text-slate-700">{lot.notes}</dd>
                  </div>
                )}
              </dl>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
