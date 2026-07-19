import { DeviceStatus } from '@prisma/client';

export const ONLINE_THRESHOLD_MS = 90_000; // < 90 s → ONLINE
export const STALE_THRESHOLD_MS = 300_000; // < 5 min → STALE, else → OFFLINE

type StatusInput = {
  status: DeviceStatus;
  lastSeenAt: Date | null;
};

/**
 * Presencia desde lastSeenAt (sin sticky UPDATING).
 * Usado tras OTA terminal / reconcile T047.
 */
export function resolvePresenceStatus(
  lastSeenAt: Date | null,
  nowMs: number = Date.now(),
): DeviceStatus {
  if (!lastSeenAt) {
    return DeviceStatus.OFFLINE;
  }
  const diffMs = nowMs - lastSeenAt.getTime();
  if (diffMs < ONLINE_THRESHOLD_MS) return DeviceStatus.ONLINE;
  if (diffMs < STALE_THRESHOLD_MS) return DeviceStatus.STALE;
  return DeviceStatus.OFFLINE;
}

/** Calcula status en runtime desde lastSeenAt; preserva UPDATING de BD. */
export function computeDeviceStatus(
  device: StatusInput,
  nowMs: number = Date.now(),
): DeviceStatus {
  if (device.status === DeviceStatus.UPDATING) {
    return DeviceStatus.UPDATING;
  }
  return resolvePresenceStatus(device.lastSeenAt, nowMs);
}
