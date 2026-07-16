import { Role } from '@prisma/client';
import {
  DEVICE_UPDATE_EVENT,
  WS_ROOM_SUPERADMIN,
  resolveClientWsRooms,
  resolveDeviceUpdateEmitRooms,
  tenantWsRoom,
} from '../../src/devices/device-update.types';

describe('device-update.types — rooms (F2)', () => {
  describe('tenantWsRoom', () => {
    it('prefija tenantId con tenant:', () => {
      expect(tenantWsRoom('tenant-a')).toBe('tenant:tenant-a');
    });
  });

  describe('resolveDeviceUpdateEmitRooms', () => {
    it('device con tenant → tenant room + superadmin', () => {
      expect(resolveDeviceUpdateEmitRooms('tenant-a')).toEqual([
        'tenant:tenant-a',
        WS_ROOM_SUPERADMIN,
      ]);
    });

    it('device sin tenant → solo superadmin', () => {
      expect(resolveDeviceUpdateEmitRooms(null)).toEqual([WS_ROOM_SUPERADMIN]);
    });
  });

  describe('resolveClientWsRooms', () => {
    it('SUPERADMIN → superadmin', () => {
      expect(
        resolveClientWsRooms({ role: Role.SUPERADMIN, tenantId: null }),
      ).toEqual([WS_ROOM_SUPERADMIN]);
    });

    it('ADMIN con tenantId → tenant room', () => {
      expect(
        resolveClientWsRooms({ role: Role.ADMIN, tenantId: 'tenant-a' }),
      ).toEqual(['tenant:tenant-a']);
    });

    it('ADMIN sin tenantId → null (rechazar)', () => {
      expect(
        resolveClientWsRooms({ role: Role.ADMIN, tenantId: null }),
      ).toBeNull();
    });

    it('ADMIN con tenantId vacío → null (rechazar)', () => {
      expect(
        resolveClientWsRooms({ role: Role.ADMIN, tenantId: '   ' }),
      ).toBeNull();
    });

    it('OPERATOR con tenantId → tenant room', () => {
      expect(
        resolveClientWsRooms({ role: Role.OPERATOR, tenantId: 'tenant-b' }),
      ).toEqual(['tenant:tenant-b']);
    });
  });

  describe('DEVICE_UPDATE_EVENT', () => {
    it('nombre de evento congelado', () => {
      expect(DEVICE_UPDATE_EVENT).toBe('device:update');
    });
  });
});
