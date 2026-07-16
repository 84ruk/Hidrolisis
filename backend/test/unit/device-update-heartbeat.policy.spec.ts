import { DeviceStatus } from '@prisma/client';
import {
  DEVICE_UPDATE_HEARTBEAT_DEBOUNCE_MS,
  DeviceUpdateHeartbeatDebounceStore,
  hasHeartbeatOperationalChange,
  resolveHeartbeatDeviceUpdate,
} from '../../src/devices/device-update-heartbeat.policy';
import { computeDeviceStatus } from '../../src/devices/device-status.utils';

function makeDevice(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-07-07T20:00:00.000Z');
  return {
    id: 'db-1',
    deviceId: 'reactor-001',
    label: null,
    macAddress: 'AA:BB:CC:DD:EE:FF',
    chipId: null,
    status: DeviceStatus.OFFLINE,
    lastSeenAt: now,
    firstSeenAt: now,
    ipAddress: '192.168.1.10',
    freeHeapBytes: 120_000,
    uptimeSeconds: 3600,
    firmwareVersion: '1.0.0',
    appliedFirmwareVersion: null,
    lastOtaAt: null,
    otaFailureCount: 0,
    configVersion: null,
    configPushedAt: null,
    configAckedAt: null,
    pendingConfigVersion: null,
    pendingConfigPushedAt: null,
    pendingConfigHash: null,
    pendingConfigRetryCount: 0,
    isAllowed: false,
    deviceSecret: null,
    deviceSecretUpdatedAt: null,
    provisioningCodeExpiresAt: null,
    provisioningBoundMac: null,
    provisioningCodeHash: null,
    assignedFirmwareId: null,
    tenantId: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('resolveHeartbeatDeviceUpdate (F4)', () => {
  const baseNow = Date.parse('2026-07-07T20:00:00.000Z');

  it('emite registration en device nuevo', () => {
    const updated = makeDevice();
    const decision = resolveHeartbeatDeviceUpdate({
      isNew: true,
      previousDevice: null,
      updatedDevice: updated,
      nowMs: baseNow,
      lastEmitAtMs: undefined,
    });

    expect(decision).toEqual({ shouldEmit: true, reason: 'registration' });
  });

  it('no emite presencia si está dentro de 60s', () => {
    const previous = makeDevice({
      lastSeenAt: new Date(baseNow - 30_000),
    });
    const updated = makeDevice({
      lastSeenAt: new Date(baseNow),
      freeHeapBytes: 119_000,
    });

    const decision = resolveHeartbeatDeviceUpdate({
      isNew: false,
      previousDevice: previous,
      updatedDevice: updated,
      nowMs: baseNow,
      lastEmitAtMs: baseNow - 10_000,
    });

    expect(decision).toEqual({ shouldEmit: false });
  });

  it('emite heartbeat de presencia si pasaron 60s', () => {
    const previous = makeDevice({
      lastSeenAt: new Date(baseNow - 30_000),
    });
    const updated = makeDevice({
      lastSeenAt: new Date(baseNow),
      uptimeSeconds: 3700,
    });

    const decision = resolveHeartbeatDeviceUpdate({
      isNew: false,
      previousDevice: previous,
      updatedDevice: updated,
      nowMs: baseNow,
      lastEmitAtMs: baseNow - DEVICE_UPDATE_HEARTBEAT_DEBOUNCE_MS,
    });

    expect(decision).toEqual({ shouldEmit: true, reason: 'heartbeat' });
  });

  it('emite status_change inmediato al recuperar ONLINE', () => {
    const staleSeen = new Date(baseNow - 200_000);
    const previous = makeDevice({ lastSeenAt: staleSeen });
    const updated = makeDevice({ lastSeenAt: new Date(baseNow) });

    expect(computeDeviceStatus(previous, baseNow)).toBe(DeviceStatus.STALE);
    expect(computeDeviceStatus(updated, baseNow)).toBe(DeviceStatus.ONLINE);

    const decision = resolveHeartbeatDeviceUpdate({
      isNew: false,
      previousDevice: previous,
      updatedDevice: updated,
      nowMs: baseNow,
      lastEmitAtMs: baseNow - 5_000,
    });

    expect(decision).toEqual({ shouldEmit: true, reason: 'status_change' });
  });

  it('emite heartbeat inmediato si cambia firmwareVersion', () => {
    const previous = makeDevice({ firmwareVersion: '1.0.0' });
    const updated = makeDevice({ firmwareVersion: '1.0.1' });

    const decision = resolveHeartbeatDeviceUpdate({
      isNew: false,
      previousDevice: previous,
      updatedDevice: updated,
      nowMs: baseNow,
      lastEmitAtMs: baseNow - 5_000,
    });

    expect(decision).toEqual({ shouldEmit: true, reason: 'heartbeat' });
  });
});

describe('hasHeartbeatOperationalChange (F4)', () => {
  it('detecta solo cambios de presencia', () => {
    const before = makeDevice();
    const after = makeDevice({
      lastSeenAt: new Date(),
      freeHeapBytes: 100_000,
      uptimeSeconds: 4000,
      ipAddress: '10.0.0.2',
    });

    expect(hasHeartbeatOperationalChange(before, after)).toBe(false);
  });
});

describe('DeviceUpdateHeartbeatDebounceStore (F4)', () => {
  it('registra y devuelve última emisión por deviceId', () => {
    const store = new DeviceUpdateHeartbeatDebounceStore();
    expect(store.lastEmittedAt('reactor-001')).toBeUndefined();
    store.recordEmit('reactor-001', 1000);
    expect(store.lastEmittedAt('reactor-001')).toBe(1000);
  });
});
