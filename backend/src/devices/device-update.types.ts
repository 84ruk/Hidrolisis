import type { DeviceWithComputedStatus } from './devices.service';
import { Role } from '@prisma/client';

/**
 * Contrato WebSocket `device:update` — F1 (tipos; emisión en F2+).
 * Documentación: backend/docs/DEVICE_UPDATE_CONTRACT.md
 */

export const DEVICE_UPDATE_EVENT = 'device:update' as const;

export const WS_ROOM_SUPERADMIN = 'superadmin' as const;

export type DeviceUpdateReason =
  | 'heartbeat'
  | 'status_change'
  | 'config_change'
  | 'approval'
  | 'revocation'
  | 'ota'
  | 'registration';

export const DEVICE_UPDATE_REASONS: readonly DeviceUpdateReason[] = [
  'heartbeat',
  'status_change',
  'config_change',
  'approval',
  'revocation',
  'ota',
  'registration',
] as const;

/** Envelope emitido en el evento Socket.IO `device:update`. */
export interface DeviceUpdateEvent {
  /** Monotónico en memoria por deviceId; desempate WS intra-runtime. No persistido en BD v1. */
  version: number;
  /** ISO 8601 — Device.updatedAt; fuente principal de orden. */
  updatedAt: string;
  reason: DeviceUpdateReason;
  device: DeviceWithComputedStatus;
}

export function tenantWsRoom(tenantId: string): string {
  return `tenant:${tenantId}`;
}

/**
 * Rooms destino para emisión de `device:update` (F2).
 * Device sin tenant → solo superadmin.
 */
export function resolveDeviceUpdateEmitRooms(deviceTenantId: string | null): string[] {
  if (deviceTenantId == null) {
    return [WS_ROOM_SUPERADMIN];
  }
  return [tenantWsRoom(deviceTenantId), WS_ROOM_SUPERADMIN];
}

/**
 * Rooms a las que un cliente WS debe unirse tras autenticarse (F2).
 * null → conexión debe rechazarse (ADMIN u otro rol sin tenant asignado).
 */
export function resolveClientWsRooms(user: {
  role: Role;
  tenantId: string | null;
}): string[] | null {
  if (user.role === Role.SUPERADMIN) {
    return [WS_ROOM_SUPERADMIN];
  }

  const tenantId = user.tenantId?.trim();
  if (!tenantId) {
    return null;
  }

  return [tenantWsRoom(tenantId)];
}

/** Construye el envelope WS a partir del snapshot y metadata de emisión. */
export function buildDeviceUpdateEvent(
  device: DeviceWithComputedStatus,
  reason: DeviceUpdateReason,
  version: number,
): DeviceUpdateEvent {
  return {
    version,
    updatedAt: device.updatedAt.toISOString(),
    reason,
    device,
  };
}
