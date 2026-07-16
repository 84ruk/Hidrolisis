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
import { Modal } from '@/components/ui/Modal';
import { useDeviceSocket } from '@/hooks/useDeviceSocket';
import type { DeviceSnapshot, DeviceUpdateEvent } from '@/lib/devices/device-update.types';
import {
  mergeDeviceListFromRest,
  upsertDeviceFromWs,
} from '@/lib/devices/mergeDevice';

// ── Types ────────────────────────────────────────────────────────────────────

type DeviceStatus = 'ONLINE' | 'STALE' | 'OFFLINE' | 'UPDATING';

interface DeviceConfig {
  shuntOhms: number;
  adsChannel: number;
  pumpMlPerStep: number;
  tempRangeMin: number;
  tempRangeMax: number;
  telemetryIntervalMs: number;
  safetyTempMaxC: number;
  pumpMaxPulsesHour: number;
  defaultTargetTempC: number;
  defaultPhMin: number;
  defaultPhMax: number;
  defaultReactionMin: number;
  defaultInactivationTempC: number;
  defaultInactivationMin: number;
  sensorPhMin: number;
  sensorPhMax: number;
  /** REQUIRED | COMMISSIONING — política de sensores por dispositivo */
  sensorMode: 'REQUIRED' | 'COMMISSIONING';
  precheckTicks: number;
  /** true = LOW = ON (opto clásico). false = HIGH = ON (Waveshare Relay-6CH) */
  relaysActiveLow: boolean;
  configVersion: number;
}

type ConfigEditForm = {
  // Calibración hardware
  shuntOhms: string;
  adsChannel: string;
  pumpMlPerStep: string;
  // Rangos de sensores
  tempRangeMin: string;
  tempRangeMax: string;
  sensorPhMin: string;
  sensorPhMax: string;
  // Operación
  telemetryIntervalMs: string;
  safetyTempMaxC: string;
  pumpMaxPulsesHour: string;
  /** REQUIRED | COMMISSIONING */
  sensorMode: 'REQUIRED' | 'COMMISSIONING';
  precheckTicks: string;
  relaysActiveLow: boolean;
  /** Confirmación explícita al activar COMMISSIONING */
  commissioningAck: boolean;
  // Defaults de proceso
  defaultTargetTempC: string;
  defaultPhMin: string;
  defaultPhMax: string;
  defaultReactionMin: string;
  defaultInactivationTempC: string;
  defaultInactivationMin: string;
};

type Device = {
  deviceId: string;
  updatedAt: string;
  _wsVersion?: number;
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
  hasSecret: boolean;
  deviceSecretUpdatedAt?: string | null;
};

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
  onGenerateCode,
  onViewCode,
  provisioningCode,
  onRevoke,
  onEditConfig,
  actionLoading,
}: {
  device: Device;
  onApprove: (deviceId: string) => Promise<void>;
  onPushConfig: (deviceId: string) => Promise<void>;
  onGenerateCode: (deviceId: string) => Promise<void>;
  onViewCode: (deviceId: string) => void;
  provisioningCode?: { code: string; expiresAt: string } | null;
  onRevoke: (deviceId: string) => void;
  onEditConfig: (device: Device) => void;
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
          {device.isAllowed && (
            <Badge variant={device.hasSecret ? 'success' : 'warning'}>
              {device.hasSecret ? 'Credenciales OK' : 'Sin credenciales'}
            </Badge>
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
        <div>
          <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Credenciales</p>
          <p className="mt-0.5 text-slate-700">
            {device.hasSecret
              ? formatRelative(device.deviceSecretUpdatedAt ?? null)
              : '—'}
          </p>
        </div>
        {device.config && (
          <>
            <div>
              <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Modo sensores</p>
              <p className={`mt-0.5 text-sm font-medium ${
                device.config.sensorMode === 'COMMISSIONING'
                  ? 'text-amber-700'
                  : 'text-slate-700'
              }`}>
                {device.config.sensorMode === 'COMMISSIONING' ? 'Commissioning' : 'Required'}
              </p>
            </div>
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
              <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Rango pH sensor</p>
              <p className="mt-0.5 text-slate-700">{device.config.sensorPhMin} – {device.config.sensorPhMax}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-slate-400 uppercase tracking-wide">Rango T° sensor</p>
              <p className="mt-0.5 text-slate-700">{device.config.tempRangeMin} – {device.config.tempRangeMax}°C</p>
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
          <>
            {device.config && (
              <Button
                variant="outline"
                size="sm"
                disabled={isLoading}
                onClick={() => onEditConfig(device)}
              >
                Editar config
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              isLoading={isLoading}
              disabled={isLoading}
              onClick={() => onPushConfig(device.deviceId)}
            >
              {isLoading ? 'Enviando...' : 'Push config'}
            </Button>
            {provisioningCode ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  isLoading={isLoading}
                  disabled={isLoading}
                  onClick={() => onViewCode(device.deviceId)}
                >
                  Ver código
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  isLoading={isLoading}
                  disabled={isLoading}
                  onClick={() => onGenerateCode(device.deviceId)}
                >
                  Generar nuevo
                </Button>
              </>
            ) : (
              <Button
                variant="outline"
                size="sm"
                isLoading={isLoading}
                disabled={isLoading}
                onClick={() => onGenerateCode(device.deviceId)}
              >
                Generar código de acceso
              </Button>
            )}
            <Button
              variant="destructive"
              size="sm"
              isLoading={isLoading}
              disabled={isLoading}
              onClick={() => onRevoke(device.deviceId)}
            >
              Revocar acceso
            </Button>
          </>
        )}
        {!device.isAllowed && (
          <p className="self-center text-xs text-slate-500">
            Este dispositivo requiere aprobación para operar.
          </p>
        )}
        {provisioningCode && (
          <p className="self-center text-xs text-slate-500">
            Código vigente hasta {new Date(provisioningCode.expiresAt).toLocaleTimeString()}.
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
  const [provisionCodes, setProvisionCodes] = useState<Record<string, { code: string; expiresAt: string }>>({});
  const [provisionCodeModal, setProvisionCodeModal] = useState<{
    deviceId: string;
    code: string;
    expiresAt: string;
  } | null>(null);
  const [registerModal, setRegisterModal] = useState(false);
  const [registerForm, setRegisterForm] = useState({ deviceId: '', label: '' });
  const [registerLoading, setRegisterLoading] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [revokeModal, setRevokeModal] = useState<string | null>(null);
  const [configModal, setConfigModal] = useState<{ deviceId: string; config: DeviceConfig } | null>(null);
  const [configForm, setConfigForm] = useState<ConfigEditForm | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [originalSensorMode, setOriginalSensorMode] = useState<'REQUIRED' | 'COMMISSIONING'>('REQUIRED');
  const toast = useToast();

  // Actualización en tiempo real vía WS; merge por updatedAt + _wsVersion (F5).
  useDeviceSocket((event) => {
    setDevices((prev) => upsertDeviceFromWs(prev, event));
  });

  const fetchDevices = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true);
    setError(null);
    const result = await api<Device[]>('/devices');
    if ('error' in result) {
      setError(result.error.message);
      if (showLoading) setDevices([]);
    } else {
      setDevices((prev) =>
        mergeDeviceListFromRest(prev, result.data as DeviceSnapshot[]),
      );
    }
    if (showLoading) setLoading(false);
  }, []);

  useEffect(() => {
    void fetchDevices(true);
    const interval = setInterval(() => void fetchDevices(false), 15_000);
    return () => clearInterval(interval);
  }, [fetchDevices]);

  const handleRegisterDevice = async () => {
    const deviceId = registerForm.deviceId.trim();
    if (!deviceId) return;
    setRegisterLoading(true);
    setRegisterError(null);
    const result = await api<Device>('/devices', {
      method: 'POST',
      body: JSON.stringify({
        deviceId,
        label: registerForm.label.trim() || undefined,
      }),
    });
    setRegisterLoading(false);
    if ('error' in result) {
      setRegisterError(result.error.message);
      return;
    }
    toast.success(`"${deviceId}" registrado. Apruébalo para continuar.`, {
      title: 'Dispositivo registrado',
    });
    setRegisterModal(false);
    setRegisterForm({ deviceId: '', label: '' });
    await fetchDevices();
  };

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

  const handleGenerateCode = async (deviceId: string) => {
    setActionLoading(deviceId);
    const result = await api<{ deviceId: string; code: string; expiresAt: string }>(
      `/devices/${deviceId}/provision/generate`,
      { method: 'POST' },
    );
    setActionLoading(null);
    if ('error' in result) {
      toast.error(result.error.message, { title: 'Error al generar código' });
      return;
    }
    setProvisionCodes((prev) => ({
      ...prev,
      [result.data.deviceId]: { code: result.data.code, expiresAt: result.data.expiresAt },
    }));
    setProvisionCodeModal({
      deviceId: result.data.deviceId,
      code: result.data.code,
      expiresAt: result.data.expiresAt,
    });
  };

  const handleViewCode = (deviceId: string) => {
    const entry = provisionCodes[deviceId];
    if (!entry) return;
    setProvisionCodeModal({ deviceId, code: entry.code, expiresAt: entry.expiresAt });
  };

  const handleRevoke = (deviceId: string) => {
    setRevokeModal(deviceId);
  };

  const confirmRevoke = async () => {
    if (!revokeModal) return;
    const deviceId = revokeModal;
    setActionLoading(deviceId);
    const result = await api<Device>(`/devices/${deviceId}/revoke`, { method: 'POST' });
    setActionLoading(null);
    setRevokeModal(null);
    if ('error' in result) {
      toast.error(result.error.message, { title: 'Error al revocar' });
      return;
    }
    toast.success(`Acceso revocado para ${deviceId}`, { title: 'Dispositivo revocado' });
    await fetchDevices();
  };

  const openConfigModal = (device: Device) => {
    if (!device.config) return;
    setConfigError(null);
    const mode = device.config.sensorMode === 'COMMISSIONING' ? 'COMMISSIONING' : 'REQUIRED';
    setOriginalSensorMode(mode);
    setConfigForm({
      shuntOhms:                String(device.config.shuntOhms),
      adsChannel:               String(device.config.adsChannel),
      pumpMlPerStep:            String(device.config.pumpMlPerStep),
      tempRangeMin:             String(device.config.tempRangeMin),
      tempRangeMax:             String(device.config.tempRangeMax),
      sensorPhMin:              String(device.config.sensorPhMin),
      sensorPhMax:              String(device.config.sensorPhMax),
      telemetryIntervalMs:      String(device.config.telemetryIntervalMs),
      safetyTempMaxC:           String(device.config.safetyTempMaxC),
      pumpMaxPulsesHour:        String(device.config.pumpMaxPulsesHour),
      sensorMode:               mode,
      precheckTicks:            String(device.config.precheckTicks ?? 3),
      relaysActiveLow:          device.config.relaysActiveLow === true,
      commissioningAck:         false,
      defaultTargetTempC:       String(device.config.defaultTargetTempC),
      defaultPhMin:             String(device.config.defaultPhMin),
      defaultPhMax:             String(device.config.defaultPhMax),
      defaultReactionMin:       String(device.config.defaultReactionMin),
      defaultInactivationTempC: String(device.config.defaultInactivationTempC),
      defaultInactivationMin:   String(device.config.defaultInactivationMin),
    });
    setConfigModal({ deviceId: device.deviceId, config: device.config });
  };

  const handleSaveConfig = async () => {
    if (!configModal || !configForm) return;
    setSavingConfig(true);
    setConfigError(null);

    const enablingCommissioning =
      configForm.sensorMode === 'COMMISSIONING' && originalSensorMode !== 'COMMISSIONING';

    if (enablingCommissioning && !configForm.commissioningAck) {
      setConfigError(
        'Debes confirmar el riesgo de COMMISSIONING antes de guardar (solo banco/demo).',
      );
      setSavingConfig(false);
      return;
    }

    const precheckTicks = parseInt(configForm.precheckTicks, 10);
    if (isNaN(precheckTicks) || precheckTicks < 1 || precheckTicks > 30) {
      setConfigError('Ticks de precheck: entero entre 1 y 30');
      setSavingConfig(false);
      return;
    }

    const payload: Record<string, number | string | boolean> = {
      sensorMode: configForm.sensorMode,
      precheckTicks,
      relaysActiveLow: configForm.relaysActiveLow,
    };
    const fields: Array<[keyof ConfigEditForm, string]> = [
      ['shuntOhms', 'Resistencia shunt (Ω)'],
      ['adsChannel', 'Canal ADS1115'],
      ['pumpMlPerStep', 'mL por pulso bomba'],
      ['tempRangeMin', 'Temp. mín sensor (°C)'],
      ['tempRangeMax', 'Temp. máx sensor (°C)'],
      ['sensorPhMin', 'pH mín sensor'],
      ['sensorPhMax', 'pH máx sensor'],
      ['telemetryIntervalMs', 'Intervalo de telemetría (ms)'],
      ['safetyTempMaxC', 'Temp. máxima de seguridad (°C)'],
      ['pumpMaxPulsesHour', 'Pulsos bomba máx/hora'],
      ['defaultTargetTempC', 'T° objetivo default (°C)'],
      ['defaultPhMin', 'pH mín proceso'],
      ['defaultPhMax', 'pH máx proceso'],
      ['defaultReactionMin', 'Duración reacción (min)'],
      ['defaultInactivationTempC', 'T° inactivación (°C)'],
      ['defaultInactivationMin', 'Duración inactivación (min)'],
    ];

    for (const [key, label] of fields) {
      const raw = configForm[key];
      if (typeof raw !== 'string') continue;
      const val = parseFloat(raw);
      if (isNaN(val)) {
        setConfigError(`${label}: valor inválido`);
        setSavingConfig(false);
        return;
      }
      payload[key] = val;
    }

    const result = await api<DeviceConfig>(`/devices/${configModal.deviceId}/config`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    setSavingConfig(false);

    if ('error' in result) {
      setConfigError(result.error.message);
      return;
    }
    toast.success(
      `Config v${result.data.configVersion} guardada (${result.data.sensorMode}). Usa "Push config" para enviarla al dispositivo.`,
      { title: 'Config actualizada' },
    );
    setConfigModal(null);
    setConfigForm(null);
    await fetchDevices();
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
            <div className="flex gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setRegisterError(null);
                  setRegisterForm({ deviceId: '', label: '' });
                  setRegisterModal(true);
                }}
              >
                Registrar dispositivo
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void fetchDevices(true)}
                disabled={loading}
              >
                {loading ? <Spinner className="size-4" /> : 'Actualizar'}
              </Button>
            </div>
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
                  onGenerateCode={handleGenerateCode}
                  onViewCode={handleViewCode}
                  provisioningCode={provisionCodes[d.deviceId]}
                  onRevoke={handleRevoke}
                  onEditConfig={openConfigModal}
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
                  onGenerateCode={handleGenerateCode}
                  onViewCode={handleViewCode}
                  provisioningCode={provisionCodes[d.deviceId]}
                  onRevoke={handleRevoke}
                  onEditConfig={openConfigModal}
                  actionLoading={actionLoading}
                />
              ))}
            </div>
          )}
          {/* Modal — registrar dispositivo */}
          <Modal
            open={registerModal}
            onClose={() => setRegisterModal(false)}
            title="Registrar dispositivo"
          >
            <div className="space-y-4">
              <p className="text-sm text-slate-600">
                Pre-registra un dispositivo antes de que se conecte. Después de registrarlo,
                apruébalo y genera su código de acceso para que se provisione automáticamente.
              </p>

              {registerError && (
                <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                  {registerError}
                </div>
              )}

              <label className="block space-y-1">
                <span className="text-sm font-medium text-slate-700">
                  Device ID <span className="text-red-500">*</span>
                </span>
                <input
                  type="text"
                  placeholder="reactor-001"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                  value={registerForm.deviceId}
                  onChange={(e) =>
                    setRegisterForm((f) => ({ ...f, deviceId: e.target.value }))
                  }
                  onKeyDown={(e) => { if (e.key === 'Enter') void handleRegisterDevice(); }}
                  autoFocus
                />
                <p className="text-xs text-slate-400">
                  Solo minúsculas, números y guiones. Debe coincidir con el ID del ESP32.
                </p>
              </label>

              <label className="block space-y-1">
                <span className="text-sm font-medium text-slate-700">Nombre descriptivo</span>
                <input
                  type="text"
                  placeholder="Reactor planta norte"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                  value={registerForm.label}
                  onChange={(e) =>
                    setRegisterForm((f) => ({ ...f, label: e.target.value }))
                  }
                />
              </label>

              <div className="flex gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  isLoading={registerLoading}
                  disabled={registerLoading || !registerForm.deviceId.trim()}
                  onClick={() => void handleRegisterDevice()}
                >
                  Registrar
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setRegisterModal(false)}
                >
                  Cancelar
                </Button>
              </div>
            </div>
          </Modal>

          {provisionCodeModal && (
            <Modal
              open={Boolean(provisionCodeModal)}
              onClose={() => setProvisionCodeModal(null)}
              title="Código de provisioning"
            >
              <div className="space-y-3">
                <p className="text-sm text-slate-600">
                  Ingresa este código en el dispositivo. El dispositivo recibirá
                  sus credenciales MQTT directamente del servidor.
                </p>
                <div className="rounded-[var(--radius-sm)] border border-slate-200 bg-slate-50 px-3 py-2">
                  <p className="text-xs text-slate-500">Dispositivo</p>
                  <p className="font-mono text-sm text-slate-900">
                    {provisionCodeModal.deviceId}
                  </p>
                </div>
                <div className="rounded-[var(--radius-sm)] border border-slate-200 bg-slate-50 px-3 py-4 text-center">
                  <p className="text-xs text-slate-500 mb-1">Código de acceso (un solo uso)</p>
                  <p className="font-mono text-3xl font-bold tracking-widest text-slate-900">
                    {provisionCodeModal.code}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Expira: {new Date(provisionCodeModal.expiresAt).toLocaleTimeString()}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void navigator.clipboard.writeText(provisionCodeModal.code);
                      toast.success('Código copiado', { title: 'Listo' });
                    }}
                  >
                    Copiar código
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setProvisionCodeModal(null)}
                  >
                    Cerrar
                  </Button>
                </div>
                <p className="text-xs text-slate-500 rounded bg-slate-50 border border-slate-200 px-2 py-1.5">
                  No es necesario guardar ningún secreto. El dispositivo gestiona
                  sus credenciales automáticamente tras ingresar el código.
                </p>
              </div>
            </Modal>
          )}
          {revokeModal && (
            <Modal
              open={Boolean(revokeModal)}
              onClose={() => setRevokeModal(null)}
              title="Revocar acceso"
            >
              <div className="space-y-4">
                <p className="text-sm text-slate-600">
                  Esto deshabilita el dispositivo y limpia sus credenciales MQTT. El dispositivo
                  deberá ser aprobado nuevamente para operar.
                </p>
                <div className="rounded-[var(--radius-sm)] border border-slate-200 bg-slate-50 px-3 py-2">
                  <p className="text-xs text-slate-500">Device ID</p>
                  <p className="font-mono text-sm text-slate-900">{revokeModal}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="destructive"
                    size="sm"
                    isLoading={actionLoading === revokeModal}
                    onClick={() => void confirmRevoke()}
                  >
                    Revocar
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setRevokeModal(null)}
                  >
                    Cancelar
                  </Button>
                </div>
              </div>
            </Modal>
          )}

          {/* Modal edición de config */}
          {configModal && configForm && (
            <Modal
              open={Boolean(configModal)}
              onClose={() => {
                setConfigModal(null);
                setConfigForm(null);
                setConfigError(null);
                setOriginalSensorMode('REQUIRED');
              }}
              title={`Editar config · ${configModal.deviceId}`}
            >
              <div className="space-y-4">
                <p className="text-xs text-slate-500">
                  Config v{configModal.config.configVersion}. Los cambios se guardan en la base de datos.
                  Usa <strong>Push config</strong> para enviarlos al dispositivo vía MQTT.
                </p>

                {configError && (
                  <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                    {configError}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 text-sm">
                  {/* Calibración hardware */}
                  <div className="col-span-2">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Calibración hardware</p>
                  </div>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">Resistencia shunt (Ω)</span>
                    <input
                      type="number"
                      step="0.1"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.shuntOhms}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, shuntOhms: e.target.value } : f)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">Canal ADS1115 (0–3)</span>
                    <input
                      type="number"
                      min={0}
                      max={3}
                      step={1}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.adsChannel}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, adsChannel: e.target.value } : f)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">mL por pulso bomba</span>
                    <input
                      type="number"
                      step="0.001"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.pumpMlPerStep}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, pumpMlPerStep: e.target.value } : f)}
                    />
                  </label>

                  {/* Operación */}
                  <div className="col-span-2">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Operación</p>
                  </div>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">Intervalo telemetría (ms)</span>
                    <input
                      type="number"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.telemetryIntervalMs}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, telemetryIntervalMs: e.target.value } : f)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">Pulsos bomba máx/hora</span>
                    <input
                      type="number"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.pumpMaxPulsesHour}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, pumpMaxPulsesHour: e.target.value } : f)}
                    />
                  </label>

                  {/* Política de sensores — seguridad operacional */}
                  <div className="col-span-2">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                      Política de sensores
                    </p>
                    <p className="mb-3 text-xs text-slate-500">
                      Por dispositivo. Default <strong>Required</strong> (fail-closed). Solo ADMIN puede cambiarlo;
                      el cambio queda en auditoría.
                    </p>
                  </div>
                  <label className="col-span-2 space-y-1">
                    <span className="text-xs font-medium text-slate-600">Modo de sensores</span>
                    <select
                      className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.sensorMode}
                      onChange={(e) => {
                        const mode = e.target.value === 'COMMISSIONING' ? 'COMMISSIONING' : 'REQUIRED';
                        setConfigForm((f) =>
                          f
                            ? {
                                ...f,
                                sensorMode: mode,
                                commissioningAck: mode === 'REQUIRED' ? false : f.commissioningAck,
                              }
                            : f,
                        );
                      }}
                    >
                      <option value="REQUIRED">Required — sensores obligatorios (producción)</option>
                      <option value="COMMISSIONING">
                        Commissioning — proceso sin sensores (banco / demo)
                      </option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">Ticks de precheck (1–30)</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      step={1}
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.precheckTicks}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, precheckTicks: e.target.value } : f)}
                    />
                    <p className="text-[11px] text-slate-400">
                      Ciclos de telemetría en PRECHECK antes de PREHEAT. Usa 1 en banco para respuesta rápida.
                    </p>
                  </label>
                  <label className="col-span-2 flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={configForm.relaysActiveLow}
                      onChange={(e) =>
                        setConfigForm((f) =>
                          f ? { ...f, relaysActiveLow: e.target.checked } : f,
                        )
                      }
                    />
                    <span className="text-xs text-slate-700">
                      <strong>Relés activo en LOW</strong> — márcalo solo en módulos opto tipo Arduino.
                      Desmarcado (default): Waveshare ESP32-S3-Relay-6CH (HIGH = ON).
                      Pines: calentador <strong>GPIO 1 (CH1)</strong>, bomba <strong>GPIO 2 (CH2)</strong>.
                    </span>
                  </label>
                  {configForm.sensorMode === 'COMMISSIONING' && (
                    <div className="col-span-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-3 space-y-2">
                      <p className="text-xs font-semibold text-amber-900">
                        Riesgo operacional — modo Commissioning
                      </p>
                      <ul className="list-disc pl-4 text-xs text-amber-800 space-y-1">
                        <li>El calentador puede encenderse sin lectura de temperatura válida.</li>
                        <li>Las fases del proceso avanzan sin sensores (no apto para planta real).</li>
                        <li>Tras pruebas, vuelve a <strong>Required</strong> y haz Push config.</li>
                      </ul>
                      {originalSensorMode !== 'COMMISSIONING' && (
                        <label className="flex items-start gap-2 pt-1 cursor-pointer">
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={configForm.commissioningAck}
                            onChange={(e) =>
                              setConfigForm((f) =>
                                f ? { ...f, commissioningAck: e.target.checked } : f,
                              )
                            }
                          />
                          <span className="text-xs text-amber-900">
                            Confirmo que este dispositivo se usará solo en banco/demo y asumo el riesgo.
                          </span>
                        </label>
                      )}
                    </div>
                  )}

                  {/* Seguridad */}
                  <div className="col-span-2">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Seguridad</p>
                  </div>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">Temp. máxima seguridad (°C)</span>
                    <input
                      type="number"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.safetyTempMaxC}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, safetyTempMaxC: e.target.value } : f)}
                    />
                  </label>

                  {/* Calibración sensor temperatura */}
                  <div className="col-span-2">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Rango sensor temperatura (Pt100)</p>
                  </div>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">Temp. mín sensor (°C)</span>
                    <input
                      type="number"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.tempRangeMin}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, tempRangeMin: e.target.value } : f)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">Temp. máx sensor (°C)</span>
                    <input
                      type="number"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.tempRangeMax}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, tempRangeMax: e.target.value } : f)}
                    />
                  </label>

                  {/* Límites sensor pH */}
                  <div className="col-span-2">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Límites sensor pH</p>
                  </div>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">pH mín sensor</span>
                    <input
                      type="number"
                      step="0.1"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.sensorPhMin}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, sensorPhMin: e.target.value } : f)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">pH máx sensor</span>
                    <input
                      type="number"
                      step="0.1"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.sensorPhMax}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, sensorPhMax: e.target.value } : f)}
                    />
                  </label>

                  {/* Defaults de receta */}
                  <div className="col-span-2">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Defaults de proceso</p>
                  </div>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">T° objetivo default (°C)</span>
                    <input
                      type="number"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.defaultTargetTempC}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, defaultTargetTempC: e.target.value } : f)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">Duración reacción (min)</span>
                    <input
                      type="number"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.defaultReactionMin}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, defaultReactionMin: e.target.value } : f)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">pH mín proceso</span>
                    <input
                      type="number"
                      step="0.1"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.defaultPhMin}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, defaultPhMin: e.target.value } : f)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">pH máx proceso</span>
                    <input
                      type="number"
                      step="0.1"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.defaultPhMax}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, defaultPhMax: e.target.value } : f)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">T° inactivación (°C)</span>
                    <input
                      type="number"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.defaultInactivationTempC}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, defaultInactivationTempC: e.target.value } : f)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-slate-600">Duración inactivación (min)</span>
                    <input
                      type="number"
                      className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                      value={configForm.defaultInactivationMin}
                      onChange={(e) => setConfigForm((f) => f ? { ...f, defaultInactivationMin: e.target.value } : f)}
                    />
                  </label>
                </div>

                <div className="flex flex-wrap gap-2 pt-2">
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={savingConfig}
                    onClick={() => void handleSaveConfig()}
                  >
                    Guardar config
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={savingConfig}
                    onClick={() => { setConfigModal(null); setConfigForm(null); setConfigError(null); }}
                  >
                    Cancelar
                  </Button>
                </div>
              </div>
            </Modal>
          )}
        </div>
      </PageContainer>
    </ProtectedRoute>
  );
}
