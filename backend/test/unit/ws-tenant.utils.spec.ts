import {
  WS_ROOM_SUPERADMIN,
  resolveTenantWsEmitRooms,
  tenantWsRoom,
} from '../../src/common/utils/ws-tenant.utils';
import {
  ALARM_EVENT,
  TELEMETRY_EVENT,
} from '../../src/common/utils/telemetry-alarm-ws.types';

describe('ws-tenant.utils (F1)', () => {
  describe('tenantWsRoom', () => {
    it('usa formato estable tenant:{id}', () => {
      expect(tenantWsRoom('tenant-a')).toBe('tenant:tenant-a');
      expect(tenantWsRoom('550e8400-e29b-41d4-a716-446655440000')).toBe(
        'tenant:550e8400-e29b-41d4-a716-446655440000',
      );
    });
  });

  describe('resolveTenantWsEmitRooms', () => {
    it('devuelve tenant room y superadmin para tenantId válido', () => {
      expect(resolveTenantWsEmitRooms('tenant-a')).toEqual([
        'tenant:tenant-a',
        WS_ROOM_SUPERADMIN,
      ]);
    });

    it('devuelve solo superadmin para tenantId null', () => {
      expect(resolveTenantWsEmitRooms(null)).toEqual([WS_ROOM_SUPERADMIN]);
    });

    it('no incluye rooms tenant cuando tenantId es null', () => {
      const rooms = resolveTenantWsEmitRooms(null);
      expect(rooms.some((r) => r.startsWith('tenant:'))).toBe(false);
    });
  });
});

describe('telemetry-alarm-ws.types (F1)', () => {
  it('congela nombres de eventos', () => {
    expect(TELEMETRY_EVENT).toBe('telemetry');
    expect(ALARM_EVENT).toBe('alarm');
  });
});
