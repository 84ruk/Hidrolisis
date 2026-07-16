import { describe, expect, it } from 'vitest';
import type { DeviceSnapshot, DeviceUpdateEvent, DeviceWithWsMeta } from './device-update.types';
import {
  mergeDeviceFromRest,
  mergeDeviceFromWs,
  mergeDeviceListFromRest,
  shouldApplyDeviceUpdate,
} from './mergeDevice';

const T0 = '2026-07-07T20:00:00.000Z';
const T1 = '2026-07-07T20:01:00.000Z';
const T2 = '2026-07-07T20:02:00.000Z';

function snapshot(overrides: Partial<DeviceSnapshot> = {}): DeviceSnapshot {
  return {
    deviceId: 'reactor-001',
    isAllowed: true,
    status: 'ONLINE',
    lastSeenAt: T1,
    firstSeenAt: T0,
    updatedAt: T1,
    macAddress: null,
    firmwareVersion: '1.0.0',
    freeHeapBytes: 100_000,
    uptimeSeconds: 60,
    ipAddress: '10.0.0.1',
    config: null,
    hasSecret: true,
    ...overrides,
  };
}

function withMeta(
  overrides: Partial<DeviceWithWsMeta> = {},
): DeviceWithWsMeta {
  return { ...snapshot(), ...overrides };
}

function wsEvent(
  overrides: Partial<DeviceUpdateEvent> & { device?: Partial<DeviceSnapshot> } = {},
): DeviceUpdateEvent {
  const { device: deviceOverrides, ...rest } = overrides;
  return {
    version: 1,
    updatedAt: T1,
    reason: 'heartbeat',
    device: snapshot(deviceOverrides ?? {}),
    ...rest,
  };
}

describe('shouldApplyDeviceUpdate', () => {
  it('aplica si no hay estado actual', () => {
    expect(shouldApplyDeviceUpdate(undefined, T1, 1)).toBe(true);
    expect(shouldApplyDeviceUpdate(undefined, T1)).toBe(true);
  });

  it('aplica WS con updatedAt más nuevo', () => {
    const current = withMeta({ updatedAt: T1, _wsVersion: 2 });
    expect(shouldApplyDeviceUpdate(current, T2, 1)).toBe(true);
  });

  it('ignora WS con updatedAt más viejo', () => {
    const current = withMeta({ updatedAt: T2, _wsVersion: 1 });
    expect(shouldApplyDeviceUpdate(current, T1, 99)).toBe(false);
  });

  it('aplica WS con mismo updatedAt y version mayor', () => {
    const current = withMeta({ updatedAt: T1, _wsVersion: 1 });
    expect(shouldApplyDeviceUpdate(current, T1, 2)).toBe(true);
  });

  it('ignora WS con mismo updatedAt y version menor o igual', () => {
    const current = withMeta({ updatedAt: T1, _wsVersion: 3 });
    expect(shouldApplyDeviceUpdate(current, T1, 2)).toBe(false);
    expect(shouldApplyDeviceUpdate(current, T1, 3)).toBe(false);
  });

  it('ignora polling con updatedAt más viejo', () => {
    const current = withMeta({ updatedAt: T2, _wsVersion: 5 });
    expect(shouldApplyDeviceUpdate(current, T1)).toBe(false);
  });

  it('aplica polling con updatedAt más nuevo', () => {
    const current = withMeta({ updatedAt: T1, _wsVersion: 5 });
    expect(shouldApplyDeviceUpdate(current, T2)).toBe(true);
  });

  it('polling no depende de version con mismo updatedAt', () => {
    const current = withMeta({ updatedAt: T1, _wsVersion: 5 });
    expect(shouldApplyDeviceUpdate(current, T1)).toBe(false);
  });
});

describe('mergeDeviceFromWs', () => {
  it('aplica envelope y guarda _wsVersion', () => {
    const merged = mergeDeviceFromWs(undefined, wsEvent({ version: 4, updatedAt: T1 }));
    expect(merged).toMatchObject({
      deviceId: 'reactor-001',
      updatedAt: T1,
      _wsVersion: 4,
    });
  });

  it('retorna null si el evento es viejo', () => {
    const current = withMeta({ updatedAt: T2, _wsVersion: 2 });
    const merged = mergeDeviceFromWs(
      current,
      wsEvent({ updatedAt: T1, version: 99 }),
    );
    expect(merged).toBeNull();
  });
});

describe('mergeDeviceFromRest', () => {
  it('aplica REST más nuevo preservando _wsVersion', () => {
    const current = withMeta({ updatedAt: T1, _wsVersion: 7, firmwareVersion: '1.0.0' });
    const merged = mergeDeviceFromRest(
      current,
      snapshot({ updatedAt: T2, firmwareVersion: '2.0.0' }),
    );
    expect(merged).toMatchObject({
      firmwareVersion: '2.0.0',
      updatedAt: T2,
      _wsVersion: 7,
    });
  });

  it('retorna null si REST es más viejo', () => {
    const current = withMeta({ updatedAt: T2, _wsVersion: 1 });
    expect(mergeDeviceFromRest(current, snapshot({ updatedAt: T1 }))).toBeNull();
  });
});

describe('mergeDeviceListFromRest', () => {
  it('no pisa device local con polling viejo', () => {
    const current = [
      withMeta({
        deviceId: 'reactor-001',
        updatedAt: T2,
        _wsVersion: 3,
        firmwareVersion: '2.0.0',
      }),
    ];
    const merged = mergeDeviceListFromRest(current, [
      snapshot({ updatedAt: T1, firmwareVersion: '1.0.0' }),
    ]);
    expect(merged[0].firmwareVersion).toBe('2.0.0');
    expect(merged[0]._wsVersion).toBe(3);
  });

  it('agrega device nuevo desde polling', () => {
    const merged = mergeDeviceListFromRest<DeviceWithWsMeta>(
      [],
      [snapshot({ deviceId: 'reactor-002' })],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.deviceId).toBe('reactor-002');
  });

  it('conserva device solo en estado local', () => {
    const current = [withMeta({ deviceId: 'reactor-ws-only' })];
    const merged = mergeDeviceListFromRest(current, [] as DeviceSnapshot[]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.deviceId).toBe('reactor-ws-only');
  });
});
