import { DeviceUpdateVersionStore } from '../../src/devices/device-update-version.store';
import { buildDeviceUpdateEvent } from '../../src/devices/device-update.types';
import type { DeviceWithComputedStatus } from '../../src/devices/devices.service';

describe('DeviceUpdateVersionStore (F3)', () => {
  it('inicia en 0 y incrementa por deviceId', () => {
    const store = new DeviceUpdateVersionStore();

    expect(store.current('dev-a')).toBe(0);
    expect(store.next('dev-a')).toBe(1);
    expect(store.next('dev-a')).toBe(2);
    expect(store.current('dev-a')).toBe(2);
  });

  it('mantiene contadores independientes por deviceId', () => {
    const store = new DeviceUpdateVersionStore();

    expect(store.next('dev-a')).toBe(1);
    expect(store.next('dev-b')).toBe(1);
    expect(store.next('dev-a')).toBe(2);
    expect(store.next('dev-b')).toBe(2);
  });
});

describe('buildDeviceUpdateEvent (F3)', () => {
  const snapshot = {
    deviceId: 'dev-1',
    updatedAt: new Date('2026-07-07T20:00:00.000Z'),
    tenantId: 'tenant-a',
  } as DeviceWithComputedStatus;

  it('construye envelope con updatedAt ISO y reason', () => {
    const envelope = buildDeviceUpdateEvent(snapshot, 'heartbeat', 3);

    expect(envelope).toEqual({
      version: 3,
      updatedAt: '2026-07-07T20:00:00.000Z',
      reason: 'heartbeat',
      device: snapshot,
    });
  });
});
