/**
 * T051 — OtaRolloutService: tenant obligatorio, isAllowed, exclusión mutua,
 * máquina de estados, cero dependencia MQTT.
 */
import { Test } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { OtaRolloutStatus, OtaRolloutWave, Prisma } from '@prisma/client';
import { OtaRolloutService } from '../../src/ota/ota-rollout.service';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('OtaRolloutService (T051 fixes)', () => {
  let service: OtaRolloutService;
  const tx = {
    tenant: { findUnique: jest.fn() },
    firmwareRelease: { findUnique: jest.fn() },
    device: { findMany: jest.fn() },
    otaRollout: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
    },
    otaRolloutMembership: { findMany: jest.fn() },
    $queryRaw: jest.fn(),
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    otaRollout: { findUnique: jest.fn() },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        OtaRolloutService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = module.get(OtaRolloutService);
    // Guard: el servicio no debe recibir MqttService
    expect((service as unknown as { mqtt?: unknown }).mqtt).toBeUndefined();
  });

  describe('create', () => {
    it('rechaza tenantId vacío', async () => {
      await expect(
        service.create({
          tenantId: '  ',
          firmwareId: 'fw1',
          targetDeviceIds: ['d1'],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('exige devices del tenant + isAllowed en la misma tx', async () => {
      tx.tenant.findUnique.mockResolvedValue({ id: 't1' });
      tx.firmwareRelease.findUnique.mockResolvedValue({ id: 'fw1' });
      tx.device.findMany.mockResolvedValue([{ deviceId: 'd1' }]); // falta d2
      await expect(
        service.create({
          tenantId: 't1',
          firmwareId: 'fw1',
          targetDeviceIds: ['d1', 'd2'],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.device.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 't1',
            isAllowed: true,
          }),
        }),
      );
    });

    it('crea DRAFT + memberships en una tx', async () => {
      tx.tenant.findUnique.mockResolvedValue({ id: 't1' });
      tx.firmwareRelease.findUnique.mockResolvedValue({ id: 'fw1' });
      tx.device.findMany.mockResolvedValue([
        { deviceId: 'd0' },
        { deviceId: 'd1' },
      ]);
      tx.otaRollout.create.mockResolvedValue({
        id: 'r1',
        status: OtaRolloutStatus.DRAFT,
        tenantId: 't1',
        memberships: [],
      });
      await service.create({
        tenantId: 't1',
        firmwareId: 'fw1',
        targetDeviceIds: ['d0', 'd1'],
        w0DeviceIds: ['d0'],
      });
      expect(tx.otaRollout.create).toHaveBeenCalled();
    });
  });

  describe('start / resume exclusión mutua', () => {
    it('start: P2002 → ConflictException', async () => {
      tx.$queryRaw.mockResolvedValue([
        {
          id: 'r1',
          status: OtaRolloutStatus.DRAFT,
          current_wave: OtaRolloutWave.W0,
          tenant_id: 't1',
        },
      ]);
      tx.otaRollout.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('unique', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      await expect(service.start('r1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('start desde COMPLETED rechazado', async () => {
      tx.$queryRaw.mockResolvedValue([
        {
          id: 'r1',
          status: OtaRolloutStatus.COMPLETED,
          current_wave: OtaRolloutWave.W2,
          tenant_id: 't1',
        },
      ]);
      await expect(service.start('r1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('máquina de estados', () => {
    it('pause desde BLOCKED inválido', async () => {
      tx.$queryRaw.mockResolvedValue([
        {
          id: 'r1',
          status: OtaRolloutStatus.BLOCKED,
          current_wave: OtaRolloutWave.W0,
          tenant_id: 't1',
        },
      ]);
      await expect(service.pause('r1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('unblock requiere reason; solo desde BLOCKED', async () => {
      tx.$queryRaw.mockResolvedValue([
        {
          id: 'r1',
          status: OtaRolloutStatus.RUNNING,
          current_wave: OtaRolloutWave.W0,
          tenant_id: 't1',
        },
      ]);
      await expect(
        service.unblock('r1', { target: 'PAUSED', reason: 'ok' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      tx.$queryRaw.mockResolvedValue([
        {
          id: 'r1',
          status: OtaRolloutStatus.BLOCKED,
          current_wave: OtaRolloutWave.W0,
          tenant_id: 't1',
        },
      ]);
      await expect(
        service.unblock('r1', { target: 'PAUSED', reason: '' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      tx.otaRollout.update.mockResolvedValue({
        id: 'r1',
        status: OtaRolloutStatus.PAUSED,
      });
      await expect(
        service.unblock('r1', { target: 'PAUSED', reason: 'ticket-1' }),
      ).resolves.toMatchObject({ status: OtaRolloutStatus.PAUSED });
    });

    it('promote desde PAUSED inválido', async () => {
      tx.$queryRaw.mockResolvedValue([
        {
          id: 'r1',
          status: OtaRolloutStatus.PAUSED,
          current_wave: OtaRolloutWave.W0,
          tenant_id: 't1',
        },
      ]);
      await expect(service.promote('r1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('cancel COMPLETED inválido', async () => {
      tx.$queryRaw.mockResolvedValue([
        {
          id: 'r1',
          status: OtaRolloutStatus.COMPLETED,
          current_wave: OtaRolloutWave.W2,
          tenant_id: 't1',
        },
      ]);
      await expect(service.cancel('r1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });
});
