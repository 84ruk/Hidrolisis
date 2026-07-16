import { DeviceStatus } from '@prisma/client';

export const ONLINE_THRESHOLD_MS = 90_000; // < 90 s → ONLINE
export const STALE_THRESHOLD_MS = 300_000; // < 5 min → STALE, else → OFFLINE

type StatusInput = {
  status: DeviceStatus;
  lastSeenAt: Date | null;
};

/** Calcula status en runtime desde lastSeenAt; preserva UPDATING de BD. */
export function computeDeviceStatus(
  device: StatusInput,
  nowMs: number = Date.now(),
): DeviceStatus {
  if (device.status === DeviceStatus.UPDATING) {
    return DeviceStatus.UPDATING;
  }
  if (!device.lastSeenAt) {
    return DeviceStatus.OFFLINE;
  }

  const diffMs = nowMs - device.lastSeenAt.getTime();
  if (diffMs < ONLINE_THRESHOLD_MS) return DeviceStatus.ONLINE;
  if (diffMs < STALE_THRESHOLD_MS) return DeviceStatus.STALE;
  return DeviceStatus.OFFLINE;
}
