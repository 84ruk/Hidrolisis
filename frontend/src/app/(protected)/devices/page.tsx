'use client';

import { useState, useEffect, useCallback } from 'react';
import { api } from '@/lib/api';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { PageContainer } from '@/components/layout/PageContainer';
import { useToast } from '@/context/ToastContext';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
  Alert,
  Badge,
  Button,
  Skeleton,
  Spinner,
} from '@/components/ui';

// ── Types ────────────────────────────────────────────────────────────────────

type DeviceStatus = 'ONLINE' | 'STALE' | 'OFFLINE' | 'UPDATING';

interface DeviceConfig {
  shuntOhms: number;
  adsChannel: number;
  pumpMlPerStep: number;
  telemetryIntervalMs: number;
  safetyTempMaxC: number;
  pumpMaxPulsesHour: number;
  defaultTargetTempC: number;
  defaultPhMin: number;
  defaultPhMax: number;
  defaultReactionMin: number;
  defaultInactivationTempC: number;
  defaultInactivationMin: number;
  configVersion: number;
}

interface Device {
  deviceId: string;
  isAllowed: boolean;
  status: DeviceStatus;
  lastSeenAt: string | null;
  firstSeenAt: string;
  macAddress: string | null;
  firmwareVersion: string | null;
  freeHeapBytes: number | null;
  uptimeSeconds: number | null;
  ipAddress: string | null;
  config: DeviceConfig | null;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function statusBadgeVariant(status: DeviceStatus) {
  switch (status) {
    case 'ONLINE':   return 'success'   as const;
    case 'STALE':    return 'warning'   as const;
    case 'OFFLINE':  return 'destructive' as const;
    case 'UPDATING': return 'default'   as const;
  }
}

function statusLabel(status: DeviceStatus) {
  switch (status) {
    case 'ONLINE':   return 'En línea';
    case 'STALE':    return 'Inactivo';
    case 'OFFLINE':  return 'Offline';
    case 'UPDATING': return 'Actualizando';
  }
}

function formatRelative(dateStr: string | null): string {
  if (!dateStr) return '—';
  const diff = Date.now() - new Date(dateStr).getTime();
  const s = Math.floor(diff / 1000);
  if (s < 60) return `hace ${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `hace ${m}min`;
  const h = Math.floor(m / 60);
  return `hace ${h}h`;
}

function formatUptime(seconds: number | null): string {
  if (seconds === null) return '—';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

// ── Device Card ───────────────────────────────────────────────────────────────

function DeviceCard({
  device,
  onApprove,
  onPushConfig,
  actionLoading,
}: {
  device: Device;
  onApprove: (deviceId: string) => Promise<void>;
  onPushConfig: (deviceId: string) => Promise<void>;
  actionLoading: string | null;
}) {
  const isLoading = actionLoading === device.deviceId;

  return (
    <div className="rounded-[var(--radius)] border border-slate-200 bg-white shadow-[var(--shadow)]">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div className="flex items-center gap-3">
          {/* Status indicator dot */}
          <span
            className={`inline-block h-2.5 w-2.5 rounded-full ${
              device.status === 'ONLINE'
                ? 'bg-emerald-500'
                : device.status === 'STALE'
                ? 'bg-amber-400'
                : device.status === 'UPDATING'
                ? 'bg-blue-400'
                : 'bg-slate-300'
            }`}
          />
          <div>
            <h3 className="font-semibold text-slate-900">{device.deviceId}</h3>
            {device.ipAddress && (
              <p className="text-xs text-slate-500">{device.ipAddress}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant={statusBadgeVariant(device.status)}>
            {statusLabel(device.status)}
          </Badge>
          {!device.isAllowed && (
            <Badge variant="warning">Pendiente</Badge>
          )}
        </div>
      </div>

      {/* Details grid */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-2 px-5 py-4 text-sm sm:grid-cols-4">
        <div>
          <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Último heartbeat</p>
          <p className="mt-0.5 text-slate-700">{formatRelative(device.lastSeenAt)}</p>
        </div>
        <div>
          <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Firmware</p>
          <p className="mt-0.5 text-slate-700">{device.firmwareVersion ?? '—'}</p>
        </div>
        <div>
          <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Uptime</p>
          <p className="mt-0.5 text-slate-700">{formatUptime(device.uptimeSeconds)}</p>
        </div>
        <div>
          <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">MAC</p>
          <p className="mt-0.5 font-mono text-xs text-slate-700">{device.macAddress ?? '—'}</p>
        </div>
        {device.config && (
          <>
            <div>
              <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Config v</p>
              <p className="mt-0.5 text-slate-700">{device.config.configVersion}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Temp. máx</p>
              <p className="mt-0.5 text-slate-700">{device.config.safetyTempMaxC}°C</p>
            </div>
            <div>
              <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Telemetría</p>
              <p className="mt-0.5 text-slate-700">{device.config.telemetryIntervalMs / 1000}s</p>
            </div>
            <div>
              <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Heap libre</p>
              <p className="mt-0.5 text-slate-700">
                {device.freeHeapBytes != null
                  ? `${Math.round(device.freeHeapBytes / 1024)} KB`
                  : '—'}
              </p>
            </div>
          </>
        )}
      </div>

      {/* Actions */}
      <div className="flex flex-wrap gap-2 border-t border-slate-100 px-5 py-3">
        {!device.isAllowed ? (
          <Button
            variant="primary"
            size="sm"
            isLoading={isLoading}
            disabled={isLoading}
            onClick={() => onApprove(device.deviceId)}
          >
            {isLoading ? 'Aprobando...' : 'Aprobar dispositivo'}
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            isLoading={isLoading}
            disabled={isLoading}
            onClick={() => onPushConfig(device.deviceId)}
          >
            {isLoading ? 'Enviando...' : 'Push config'}
          </Button>
        )}
        {!device.isAllowed && (
          <p className="self-center text-xs text-slate-500">
            Este dispositivo requiere aprobación para operar.
          </p>
        )}
      </div>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function DevicesPage() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const toast = useToast();

  const fetchDevices = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await api<Device[]>('/devices');
    if ('error' in result) {
      setError(result.error.message);
      setDevices([]);
    } else {
      setDevices(result.data);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void fetchDevices();
    // Auto-refresh cada 15s para ver cambios de status
    const interval = setInterval(() => void fetchDevices(), 15_000);
    return () => clearInterval(interval);
  }, [fetchDevices]);

  const handleApprove = async (deviceId: string) => {
    setActionLoading(deviceId);
    const result = await api<Device>(`/devices/${deviceId}/approve`, { method: 'POST' });
    setActionLoading(null);
    if ('error' in result) {
      toast.error(result.error.message, { title: 'Error al aprobar' });
    } else {
      toast.success(`${deviceId} aprobado. Config inicial enviada por MQTT.`, {
        title: 'Dispositivo aprobado',
      });
      await fetchDevices();
    }
  };

  const handlePushConfig = async (deviceId: string) => {
    setActionLoading(deviceId);
    const result = await api<{ pushed: boolean }>(`/devices/${deviceId}/config/push`, {
      method: 'POST',
    });
    setActionLoading(null);
    if ('error' in result) {
      toast.error(result.error.message, { title: 'Error al enviar config' });
    } else {
      toast.success(`Config enviada a ${deviceId} vía MQTT (retain).`, {
        title: 'Config enviada',
      });
    }
  };

  const pending  = devices.filter((d) => !d.isAllowed);
  const approved = devices.filter((d) => d.isAllowed);

  return (
    <ProtectedRoute requireAdmin>
      <PageContainer>
        <div className="space-y-6">
          {/* Title */}
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Dispositivos
              </h1>
              <p className="mt-1 text-slate-600">
                ESP32 conectados al broker MQTT · actualización automática cada 15s
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void fetchDevices()}
              disabled={loading}
            >
              {loading ? <Spinner className="size-4" /> : 'Actualizar'}
            </Button>
          </div>

          {/* Error */}
          {error && (
            <Alert variant="error" title="Error al cargar dispositivos">
              {error}
            </Alert>
          )}

          {/* Loading skeleton */}
          {loading && devices.length === 0 && (
            <div className="space-y-3">
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          )}

          {/* Empty state */}
          {!loading && !error && devices.length === 0 && (
            <Card>
              <CardContent className="py-12 text-center">
                <p className="text-slate-500 text-sm">
                  Ningún dispositivo detectado todavía.
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  Cuando el ESP32 envíe su primer heartbeat aparecerá aquí automáticamente.
                </p>
              </CardContent>
            </Card>
          )}

          {/* Pending devices */}
          {pending.length > 0 && (
            <div className="space-y-3">
              <Card>
                <CardHeader>
                  <CardTitle>Pendientes de aprobación</CardTitle>
                  <CardDescription>
                    Estos dispositivos se auto-registraron pero aún no están autorizados.
                  </CardDescription>
                </CardHeader>
              </Card>
              {pending.map((d) => (
                <DeviceCard
                  key={d.deviceId}
                  device={d}
                  onApprove={handleApprove}
                  onPushConfig={handlePushConfig}
                  actionLoading={actionLoading}
                />
              ))}
            </div>
          )}

          {/* Approved devices */}
          {approved.length > 0 && (
            <div className="space-y-3">
              <Card>
                <CardHeader>
                  <CardTitle>Dispositivos activos</CardTitle>
                  <CardDescription>
                    {approved.filter((d) => d.status === 'ONLINE').length} en línea ·{' '}
                    {approved.filter((d) => d.status === 'STALE').length} inactivos ·{' '}
                    {approved.filter((d) => d.status === 'OFFLINE').length} offline
                  </CardDescription>
                </CardHeader>
              </Card>
              {approved.map((d) => (
                <DeviceCard
                  key={d.deviceId}
                  device={d}
                  onApprove={handleApprove}
                  onPushConfig={handlePushConfig}
                  actionLoading={actionLoading}
                />
              ))}
            </div>
          )}
        </div>
      </PageContainer>
    </ProtectedRoute>
  );
}
