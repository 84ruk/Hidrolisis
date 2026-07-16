import { NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';
import {
  assertTenantAccessToDevice,
  assertTenantAccessToLot,
  assertTenantAccessToOperationalAlert,
  buildOperationalAlertTenantWhere,
  resolveDeviceTenantWhere,
  resolveReactorTenantFilter,
} from '../../src/common/utils/reactor-tenant.utils';

const mockPrisma = {
  device: { findUnique: jest.fn(), findMany: jest.fn() },
  reactorLot: { findUnique: jest.fn() },
};

describe('reactor-tenant.utils (018)', () => {
  describe('resolveReactorTenantFilter', () => {
    it('SUPERADMIN sin filtro', () => {
      expect(
        resolveReactorTenantFilter({
          role: Role.SUPERADMIN,
          tenantId: null,
        } as never),
      ).toBeUndefined();
    });

    it('ADMIN con tenantId', () => {
      expect(
        resolveReactorTenantFilter({
          role: Role.ADMIN,
          tenantId: 'tenant-a',
        } as never),
      ).toBe('tenant-a');
    });
  });

  describe('resolveDeviceTenantWhere', () => {
    it('SUPERADMIN sin restricción', () => {
      expect(resolveDeviceTenantWhere(undefined)).toEqual({});
    });

    it('tenant filtrado', () => {
      expect(resolveDeviceTenantWhere('tenant-a')).toEqual({ tenantId: 'tenant-a' });
    });
  });

  describe('assertTenantAccessToDevice', () => {
    const adminA = { role: Role.ADMIN, tenantId: 'tenant-a' } as never;
    const superadmin = { role: Role.SUPERADMIN, tenantId: null } as never;

    it('permite SUPERADMIN en device sin tenant', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({ tenantId: null });
      await expect(
        assertTenantAccessToDevice(mockPrisma as never, superadmin, 'dev-1'),
      ).resolves.toBeUndefined();
    });

    it('rechaza ADMIN en device de otro tenant con NotFound', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({ tenantId: 'tenant-b' });
      await expect(
        assertTenantAccessToDevice(mockPrisma as never, adminA, 'dev-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('rechaza ADMIN en device sin tenant', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({ tenantId: null });
      await expect(
        assertTenantAccessToDevice(mockPrisma as never, adminA, 'dev-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('assertTenantAccessToLot', () => {
    const adminA = { role: Role.ADMIN, tenantId: 'tenant-a' } as never;

    it('rechaza ADMIN en lot de otro tenant', async () => {
      mockPrisma.reactorLot.findUnique.mockResolvedValue({ tenantId: 'tenant-b' });
      await expect(
        assertTenantAccessToLot(mockPrisma as never, adminA, 'lot-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('buildOperationalAlertTenantWhere (019)', () => {
    it('SUPERADMIN sin restricción', async () => {
      await expect(buildOperationalAlertTenantWhere(mockPrisma as never, undefined)).resolves.toEqual(
        {},
      );
    });

    it('tenant filtrado incluye legacy device fallback', async () => {
      mockPrisma.device.findMany.mockResolvedValue([{ deviceId: 'dev-a' }]);
      await expect(buildOperationalAlertTenantWhere(mockPrisma as never, 'tenant-a')).resolves.toEqual({
        OR: [
          { tenantId: 'tenant-a' },
          { tenantId: null, entity: 'Device', entityId: { in: ['dev-a'] } },
        ],
      });
    });
  });

  describe('assertTenantAccessToOperationalAlert (019)', () => {
    const adminA = { role: Role.ADMIN, tenantId: 'tenant-a' } as never;

    it('permite alerta del mismo tenant', async () => {
      await expect(
        assertTenantAccessToOperationalAlert(mockPrisma as never, adminA, {
          tenantId: 'tenant-a',
          entity: 'Device',
          entityId: 'dev-a',
        }),
      ).resolves.toBeUndefined();
    });

    it('rechaza alerta de otro tenant', async () => {
      await expect(
        assertTenantAccessToOperationalAlert(mockPrisma as never, adminA, {
          tenantId: 'tenant-b',
          entity: 'Device',
          entityId: 'dev-b',
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
