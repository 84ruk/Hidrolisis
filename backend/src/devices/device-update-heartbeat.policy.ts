import type { Device } from '@prisma/client';
import { DeviceStatus } from '@prisma/client';
import type { DeviceUpdateReason } from './device-update.types';
import { computeDeviceStatus } from './device-status.utils';

/** Ventana mínima entre emisiones WS por heartbeat de solo presencia (F4). */
export const DEVICE_UPDATE_HEARTBEAT_DEBOUNCE_MS = 60_000;

/** Campos de presencia actualizados en cada heartbeat sin relevancia operativa inmediata. */
const HEARTBEAT_PRESENCE_FIELDS = [
  'lastSeenAt',
  'freeHeapBytes',
  'uptimeSeconds',
  'ipAddress',
] as const satisfies ReadonlyArray<keyof Device>;

/**
 * Campos operativos del snapshot que pueden cambiar en heartbeat y afectan la UI.
 * Excluye campos de presencia (§ debounce F4).
 */
const HEARTBEAT_OPERATIONAL_FIELDS = [
  'macAddress',
  'firmwareVersion',
  'isAllowed',
  'status',
  'appliedFirmwareVersion',
  'lastOtaAt',
  'otaFailureCount',
  'configVersion',
  'configPushedAt',
  'configAckedAt',
  'pendingConfigVersion',
  'pendingConfigPushedAt',
  'pendingConfigHash',
  'pendingConfigRetryCount',
  'label',
  'chipId',
  'tenantId',
] as const satisfies ReadonlyArray<keyof Device>;

export type HeartbeatEmitDecision =
  | { shouldEmit: true; reason: DeviceUpdateReason }
  | { shouldEmit: false };

/** Última emisión WS por heartbeat (cualquier reason) por deviceId — solo runtime. */
export class DeviceUpdateHeartbeatDebounceStore {
  private readonly lastEmitAtMs = new Map<string, number>();

  lastEmittedAt(deviceId: string): number | undefined {
    return this.lastEmitAtMs.get(deviceId);
  }

  recordEmit(deviceId: string, atMs: number): void {
    this.lastEmitAtMs.set(deviceId, atMs);
  }
}

function isPresenceOnlyHeartbeatChange(before: Device, after: Device): boolean {
  for (const field of HEARTBEAT_OPERATIONAL_FIELDS) {
    if (!valuesEqual(before[field], after[field])) {
      return false;
    }
  }
  return true;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

/** Cambio operativo distinto de presencia en el upsert de heartbeat. */
export function hasHeartbeatOperationalChange(before: Device, after: Device): boolean {
  return !isPresenceOnlyHeartbeatChange(before, after);
}

/**
 * Decide si un heartbeat debe emitir `device:update` y con qué reason (F4).
 * No persiste estado; el caller debe llamar `recordEmit` tras emitir.
 */
export function resolveHeartbeatDeviceUpdate(input: {
  isNew: boolean;
  previousDevice: Device | null;
  updatedDevice: Device;
  nowMs: number;
  lastEmitAtMs: number | undefined;
}): HeartbeatEmitDecision {
  const previousComputedStatus =
    input.previousDevice != null
      ? computeDeviceStatus(input.previousDevice, input.nowMs)
      : null;
  const newComputedStatus = computeDeviceStatus(input.updatedDevice, input.nowMs);

  if (input.isNew) {
    return { shouldEmit: true, reason: 'registration' };
  }

  if (
    previousComputedStatus != null &&
    previousComputedStatus !== newComputedStatus
  ) {
    return { shouldEmit: true, reason: 'status_change' };
  }

  if (
    input.previousDevice != null &&
    hasHeartbeatOperationalChange(input.previousDevice, input.updatedDevice)
  ) {
    return { shouldEmit: true, reason: 'heartbeat' };
  }

  const lastEmit = input.lastEmitAtMs;
  if (
    lastEmit === undefined ||
    input.nowMs - lastEmit >= DEVICE_UPDATE_HEARTBEAT_DEBOUNCE_MS
  ) {
    return { shouldEmit: true, reason: 'heartbeat' };
  }

  return { shouldEmit: false };
}

/** Expuesto para tests/documentación. */
export const HEARTBEAT_PRESENCE_FIELD_NAMES = HEARTBEAT_PRESENCE_FIELDS;
