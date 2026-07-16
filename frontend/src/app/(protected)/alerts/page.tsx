'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { PageContainer } from '@/components/layout/PageContainer';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui';
import { Button, Badge, Alert, Spinner } from '@/components/ui';
import {
  getAlerts,
  resolveAlert,
  type OperationalAlert,
  type OperationalAlertSeverity,
  type OperationalAlertType,
} from '@/lib/alerts';

const severityStyles: Record<OperationalAlertSeverity, string> = {
  LOW: 'bg-slate-100 text-slate-700',
  MEDIUM: 'bg-amber-100 text-amber-800',
  HIGH: 'bg-orange-100 text-orange-800',
  CRITICAL: 'bg-red-100 text-red-800',
};

const typeLabels: Record<OperationalAlertType, string> = {
  CONFIG_RETRY_EXHAUSTED: 'Reintentos agotados',
  DEVICE_UNAUTHORIZED: 'Dispositivo no autorizado',
  CONFIG_REJECTED: 'Config rechazada',
  MAC_CONFLICT: 'Conflicto de MAC',
};

type ResolvedFilter = 'active' | 'resolved' | 'all';

export default function AlertsPage() {
  const [alerts, setAlerts] = useState<OperationalAlert[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resolvedFilter, setResolvedFilter] = useState<ResolvedFilter>('active');
  const [typeFilter, setTypeFilter] = useState<OperationalAlertType | 'all'>('all');
  const [severityFilter, setSeverityFilter] = useState<OperationalAlertSeverity | 'all'>('all');
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const resolvedParam = useMemo(() => {
    if (resolvedFilter === 'all') return undefined;
    return resolvedFilter === 'resolved';
  }, [resolvedFilter]);

  const fetchAlerts = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await getAlerts({
      page: 1,
      limit: 100,
      resolved: resolvedParam,
      type: typeFilter === 'all' ? undefined : typeFilter,
      severity: severityFilter === 'all' ? undefined : severityFilter,
    });

    if ('error' in result) {
      setError(result.error.message);
      setAlerts([]);
      setTotal(0);
    } else {
      setAlerts(result.data.data);
      setTotal(result.data.total);
    }
    setLoading(false);
  }, [resolvedParam, typeFilter, severityFilter]);

  useEffect(() => {
    void fetchAlerts();
  }, [fetchAlerts]);

  const handleResolve = async (id: string) => {
    setResolvingId(id);
    const result = await resolveAlert(id);
    if ('error' in result) {
      setError(result.error.message);
      setResolvingId(null);
      return;
    }
    setResolvingId(null);
    await fetchAlerts();
  };

  return (
    <ProtectedRoute requireAdmin>
      <PageContainer>
        <div className="space-y-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Alertas operativas</h1>
            <p className="mt-1 text-slate-600">
              Monitorea eventos críticos del sistema y resuélvelos cuando estén controlados.
            </p>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Filtros</CardTitle>
              <CardDescription>Refina la búsqueda de alertas.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-3">
              <div className="flex items-center gap-2">
                <span className="text-sm text-slate-600">Estado</span>
                <select
                  value={resolvedFilter}
                  onChange={(e) => setResolvedFilter(e.target.value as ResolvedFilter)}
                  className="rounded-[var(--radius-sm)] border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="active">Activas</option>
                  <option value="resolved">Resueltas</option>
                  <option value="all">Todas</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm text-slate-600">Tipo</span>
                <select
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value as OperationalAlertType | 'all')}
                  className="rounded-[var(--radius-sm)] border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="all">Todos</option>
                  {Object.keys(typeLabels).map((type) => (
                    <option key={type} value={type}>
                      {typeLabels[type as OperationalAlertType]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm text-slate-600">Severidad</span>
                <select
                  value={severityFilter}
                  onChange={(e) => setSeverityFilter(e.target.value as OperationalAlertSeverity | 'all')}
                  className="rounded-[var(--radius-sm)] border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="all">Todas</option>
                  {(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as OperationalAlertSeverity[]).map((sev) => (
                    <option key={sev} value={sev}>
                      {sev}
                    </option>
                  ))}
                </select>
              </div>
              <Button variant="outline" size="sm" onClick={() => void fetchAlerts()}>
                Refrescar
              </Button>
            </CardContent>
          </Card>

          {error && (
            <Alert variant="error">{error}</Alert>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Alertas</CardTitle>
              <CardDescription>{total} alertas encontradas</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              {loading ? (
                <div className="flex flex-col items-center gap-3 py-10">
                  <Spinner className="size-8" />
                  <p className="text-sm text-slate-500">Cargando alertas...</p>
                </div>
              ) : alerts.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  No hay alertas para este filtro.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-200">
                    <thead className="bg-slate-50">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Severidad
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Tipo
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Detalle
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Entidad
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Ocurrencias
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Última vez
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Estado
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Acción
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 bg-white">
                      {alerts.map((alert) => (
                        <tr key={alert.id} className="hover:bg-slate-50/60">
                          <td className="px-4 py-3">
                            <Badge className={severityStyles[alert.severity]}>{alert.severity}</Badge>
                          </td>
                          <td className="px-4 py-3 text-sm text-slate-800">
                            {typeLabels[alert.type] ?? alert.type}
                          </td>
                          <td className="px-4 py-3 text-sm text-slate-600">
                            {alert.message}
                          </td>
                          <td className="px-4 py-3 text-sm text-slate-600">
                            {alert.entity ?? '—'}
                            {alert.entityId ? ` / ${alert.entityId}` : ''}
                          </td>
                          <td className="px-4 py-3 text-sm text-slate-600">
                            {alert.occurrences}
                          </td>
                          <td className="px-4 py-3 text-sm text-slate-600">
                            {new Date(alert.lastSeenAt).toLocaleString('es-MX')}
                          </td>
                          <td className="px-4 py-3 text-sm text-slate-600">
                            {alert.resolvedAt ? 'Resuelta' : 'Activa'}
                          </td>
                          <td className="px-4 py-3">
                            {alert.resolvedAt ? (
                              <span className="text-xs text-slate-400">
                                {alert.resolvedByEmail ?? '—'}
                              </span>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                isLoading={resolvingId === alert.id}
                                onClick={() => handleResolve(alert.id)}
                              >
                                Resolver
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </PageContainer>
    </ProtectedRoute>
  );
}
