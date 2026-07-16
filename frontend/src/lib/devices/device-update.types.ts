/**
 * Contrato WebSocket `device:update` — F1 (tipos; consumo en F5+).
 * Documentación: backend/docs/DEVICE_UPDATE_CONTRACT.md
 */

export const DEVICE_UPDATE_EVENT = 'device:update' as const;

export type DeviceStatus = 'ONLINE' | 'STALE' | 'OFFLINE' | 'UPDATING';

export type DeviceUpdateReason =
  | 'heartbeat'
  | 'status_change'
  | 'config_change'
  | 'approval'
  | 'revocation'
  | 'ota'
  | 'registration';

/** Snapshot REST — alineado con GET /devices (sin `version` en v1). */
export interface DeviceSnapshot {
  deviceId: string;
  tenantId?: string | null;
  label?: string | null;
  isAllowed: boolean;
  status: DeviceStatus;
  lastSeenAt: string | null;
  firstSeenAt: string;
  updatedAt: string;
  macAddress: string | null;
  firmwareVersion: string | null;
  freeHeapBytes: number | null;
  uptimeSeconds: number | null;
  ipAddress: string | null;
  config: Record<string, unknown> | null;
  hasSecret: boolean;
  deviceSecretUpdatedAt?: string | null;
}

/** Envelope del evento Socket.IO `device:update`. */
export interface DeviceUpdateEvent {
  version: number;
  updatedAt: string;
  reason: DeviceUpdateReason;
  device: DeviceSnapshot;
}

/**
 * Estado de cliente: snapshot REST + metadata WS opcional.
 * `_wsVersion` no viene del backend por REST; solo se usa para desempate WS.
 */
export interface DeviceWithWsMeta extends DeviceSnapshot {
  _wsVersion?: number;
}
