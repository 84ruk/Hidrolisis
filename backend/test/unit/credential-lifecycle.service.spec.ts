import { Test } from '@nestjs/testing';
import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CredentialRotationStatus } from '@prisma/client';
import * as argon2 from 'argon2';
import { PrismaService } from '../../src/prisma/prisma.service';
import { CredentialLifecycleService } from '../../src/credential-lifecycle/credential-lifecycle.service';
import {
  CREDENTIAL_LIFECYCLE_PUBLISHER,
  type CredentialLifecyclePublisher,
} from '../../src/credential-lifecycle/credential-lifecycle.publisher';
import {
  planRecoveryAction,
  shouldSkipBootMutation,
} from '../../src/credential-lifecycle/credential-lifecycle.recovery';

describe('CredentialLifecycleService', () => {
  const mqttDeviceId = 'reactor-001';
  const devicePk = 'cuid-device-1';

  let service: CredentialLifecycleService;
  let mockPrisma: {
    device: { findUnique: jest.Mock };
    deviceCredentialRotation: {
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    $transaction: jest.Mock;
    $queryRaw: jest.Mock;
  };
  let mockPublisher: jest.Mocked<CredentialLifecyclePublisher>;
  let configMap: Record<string, unknown>;

  beforeEach(async () => {
    configMap = { 'credentialLifecycle.enabled': true };

    mockPrisma = {
      device: { findUnique: jest.fn() },
      deviceCredentialRotation: {
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      $transaction: jest.fn(),
      $queryRaw: jest.fn(),
    };

    mockPublisher = {
      publishPrepare: jest.fn().mockResolvedValue(undefined),
      publishCommit: jest.fn().mockResolvedValue(undefined),
      publishFinalize: jest.fn().mockResolvedValue(undefined),
      publishAbort: jest.fn().mockResolvedValue(undefined),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        CredentialLifecycleService,
        { provide: PrismaService, useValue: mockPrisma },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => configMap[key] },
        },
        { provide: CREDENTIAL_LIFECYCLE_PUBLISHER, useValue: mockPublisher },
      ],
    }).compile();

    service = moduleRef.get(CredentialLifecycleService);
  });

  function stubDevice(allowed = true) {
    mockPrisma.device.findUnique.mockResolvedValue({
      id: devicePk,
      deviceId: mqttDeviceId,
      isAllowed: allowed,
    });
  }

  function stubCreateFlow(created: { id: string }) {
    mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(null);
    let lastRotationId = '';
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: devicePk }]),
        deviceCredentialRotation: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockImplementation(({ data }: { data: { rotationId: string } }) => {
            lastRotationId = data.rotationId;
            return {
              id: created.id,
              rotationId: data.rotationId,
              deviceId: devicePk,
              status: CredentialRotationStatus.pending_delivery,
              pendingSecretHash: '$argon2-hash',
              preparePublishedAt: null,
              createdAt: new Date(),
            };
          }),
        },
      };
      return fn(tx);
    });
    mockPrisma.deviceCredentialRotation.update.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({
          id: created.id,
          rotationId: lastRotationId,
          deviceId: devicePk,
          status: data.status ?? CredentialRotationStatus.pending_device_save,
          preparePublishedAt: data.preparePublishedAt ?? new Date(),
          createdAt: new Date(),
        }),
    );
  }

  describe('start', () => {
    it('crea rotación, publica prepare y pasa a pending_device_save', async () => {
      stubDevice();
      stubCreateFlow({ id: 'rot-row-1' });

      const view = await service.start(mqttDeviceId, 'actor-1');

      expect(view.resumed).toBe(false);
      expect(view.status).toBe('pending_device_save');
      expect(view.rotationId).toHaveLength(32);
      expect(mockPublisher.publishPrepare).toHaveBeenCalledTimes(1);
      const [, rotId, password] = mockPublisher.publishPrepare.mock.calls[0];
      expect(rotId).toBe(view.rotationId);
      expect(password).toMatch(/^[a-f0-9]{48}$/);

      const updateArg = mockPrisma.deviceCredentialRotation.update.mock.calls[0][0];
      expect(updateArg.data.status).toBe('pending_device_save');
      expect(updateArg.data.preparePublishedAt).toBeInstanceOf(Date);
    });

    it('persiste solo hash argon2, nunca plaintext', async () => {
      stubDevice();
      let createData: { pendingSecretHash?: string } | undefined;
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(null);
      mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $queryRaw: jest.fn().mockResolvedValue([{ id: devicePk }]),
          deviceCredentialRotation: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockImplementation(({ data }) => {
              createData = data;
              return {
                id: 'rot-row-2',
                rotationId: data.rotationId,
                deviceId: devicePk,
                status: data.status,
                pendingSecretHash: data.pendingSecretHash,
                preparePublishedAt: null,
                createdAt: new Date(),
              };
            }),
          },
        };
        return fn(tx);
      });
      mockPrisma.deviceCredentialRotation.update.mockResolvedValue({
        id: 'rot-row-2',
        rotationId: 'x'.repeat(32),
        deviceId: devicePk,
        status: CredentialRotationStatus.pending_device_save,
        preparePublishedAt: new Date(),
        createdAt: new Date(),
      });

      await service.start(mqttDeviceId);
      const password = mockPublisher.publishPrepare.mock.calls[0][2] as string;

      expect(createData?.pendingSecretHash).toBeDefined();
      expect(createData?.pendingSecretHash).not.toBe(password);
      expect(createData?.pendingSecretHash).toMatch(/^\$argon2/);
      expect(await argon2.verify(createData!.pendingSecretHash!, password)).toBe(true);

      const serialized = JSON.stringify(createData);
      expect(serialized).not.toContain(password);
    });

    it('no loguea plaintext del password', async () => {
      stubDevice();
      stubCreateFlow({ id: 'rot-row-log' });

      const { Logger } = await import('@nestjs/common');
      const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const errSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await service.start(mqttDeviceId);
      const password = mockPublisher.publishPrepare.mock.calls[0][2] as string;

      for (const call of [...logSpy.mock.calls, ...errSpy.mock.calls]) {
        expect(String(call[0])).not.toContain(password);
      }
      logSpy.mockRestore();
      errSpy.mockRestore();
    });

    it('flag false bloquea start nuevo', async () => {
      configMap['credentialLifecycle.enabled'] = false;
      await expect(service.start(mqttDeviceId)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.device.findUnique).not.toHaveBeenCalled();
      expect(mockPublisher.publishPrepare).not.toHaveBeenCalled();
    });

    it('device inexistente → NotFound', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);
      await expect(service.start(mqttDeviceId)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('device no aprobado → Forbidden', async () => {
      stubDevice(false);
      await expect(service.start(mqttDeviceId)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('start repetido es idempotente: no crea ni publica otro secreto', async () => {
      stubDevice();
      const active = {
        id: 'rot-active',
        rotationId: 'cc'.repeat(16),
        deviceId: devicePk,
        status: CredentialRotationStatus.pending_device_save,
        preparePublishedAt: new Date(),
        createdAt: new Date(),
      };
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(active);

      const first = await service.start(mqttDeviceId);
      const second = await service.start(mqttDeviceId);

      expect(first.resumed).toBe(true);
      expect(second.resumed).toBe(true);
      expect(first.rotationId).toBe(active.rotationId);
      expect(second.rotationId).toBe(active.rotationId);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPublisher.publishPrepare).not.toHaveBeenCalled();
    });

    it('fallo de publish aborta y no deja pending_delivery activo', async () => {
      stubDevice();
      stubCreateFlow({ id: 'rot-fail' });
      mockPublisher.publishPrepare.mockRejectedValueOnce(new Error('broker down'));
      mockPrisma.deviceCredentialRotation.update.mockResolvedValue({
        id: 'rot-fail',
        status: CredentialRotationStatus.aborted,
      });

      await expect(service.start(mqttDeviceId)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      const abortUpdate = mockPrisma.deviceCredentialRotation.update.mock.calls.find(
        (c) => c[0].data?.status === 'aborted' || c[0].data?.reason === 'prepare_publish_failed',
      );
      expect(abortUpdate).toBeDefined();
      expect(abortUpdate![0].data.pendingSecretHash).toBeNull();
      expect(abortUpdate![0].data.reason).toBe('prepare_publish_failed');
    });

    it('conflicto de carrera en create reanuda la activa existente', async () => {
      stubDevice();
      mockPrisma.deviceCredentialRotation.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'rot-race',
          rotationId: 'ee'.repeat(16),
          deviceId: devicePk,
          status: CredentialRotationStatus.pending_delivery,
          preparePublishedAt: null,
          createdAt: new Date(),
        });

      const { Prisma } = await import('@prisma/client');
      const err = new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: '5',
      });

      mockPrisma.$transaction.mockRejectedValue(err);

      const view = await service.start(mqttDeviceId);
      expect(view.resumed).toBe(true);
      expect(view.rotationId).toBe('ee'.repeat(16));
      expect(mockPublisher.publishPrepare).not.toHaveBeenCalled();
    });
  });
});

describe('credential-lifecycle.recovery helpers', () => {
  it('flag off con activa permite recovery finalize', () => {
    expect(
      planRecoveryAction({
        lifecycleEnabled: false,
        status: 'pending_finalize',
      }),
    ).toEqual({ action: 're_publish_finalize' });
  });

  it('pending_delivery sin plaintext → abort_pre_saved', () => {
    expect(
      planRecoveryAction({
        lifecycleEnabled: true,
        status: 'pending_delivery',
        hasPlaintextInMemory: false,
      }),
    ).toEqual({ action: 'abort_pre_saved' });
  });

  it('shouldSkipBootMutation true solo sin activas y flag off', () => {
    expect(
      shouldSkipBootMutation({ lifecycleEnabled: false, hasNonTerminalRotations: false }),
    ).toBe(true);
    expect(
      shouldSkipBootMutation({ lifecycleEnabled: false, hasNonTerminalRotations: true }),
    ).toBe(false);
  });
});
