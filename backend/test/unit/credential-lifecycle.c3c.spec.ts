import { Test } from '@nestjs/testing';
import {
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CredentialRotationStatus, Role } from '@prisma/client';
import * as argon2 from 'argon2';
import { PrismaService } from '../../src/prisma/prisma.service';
import { CredentialLifecycleService } from '../../src/credential-lifecycle/credential-lifecycle.service';
import {
  CREDENTIAL_LIFECYCLE_PUBLISHER,
  type CredentialLifecyclePublisher,
} from '../../src/credential-lifecycle/credential-lifecycle.publisher';
import { CredentialLifecycleController } from '../../src/credential-lifecycle/credential-lifecycle.controller';
import { AuditService } from '../../src/audit/audit.service';
import { DevicesController } from '../../src/devices/devices.controller';
import { DevicesService } from '../../src/devices/devices.service';
import { JwtAuthGuard } from '../../src/common/guards/jwt-auth.guard';
import { TenantGuard } from '../../src/common/guards/tenant.guard';
import { RolesGuard } from '../../src/common/guards/roles.guard';
import * as tenantUtils from '../../src/common/utils/reactor-tenant.utils';

describe('CredentialLifecycle C3C — auth + proof + API', () => {
  const mqttDeviceId = 'reactor-001';
  const devicePk = 'cuid-device-1';
  const rotationId = 'aa'.repeat(16);

  let service: CredentialLifecycleService;
  let mockPrisma: {
    device: { findUnique: jest.Mock; update: jest.Mock };
    deviceCredentialRotation: {
      findFirst: jest.Mock;
      update: jest.Mock;
    };
    $transaction: jest.Mock;
  };
  let mockPublisher: jest.Mocked<CredentialLifecyclePublisher>;
  let configMap: Record<string, unknown>;

  beforeEach(async () => {
    configMap = { 'credentialLifecycle.enabled': true };
    mockPrisma = {
      device: {
        findUnique: jest.fn().mockResolvedValue({ id: devicePk, deviceId: mqttDeviceId }),
        update: jest.fn(),
      },
      deviceCredentialRotation: {
        findFirst: jest.fn(),
        update: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({ status: data.status }),
        ),
      },
      $transaction: jest.fn(),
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

  function activeRow(overrides: Record<string, unknown> = {}) {
    return {
      id: 'row-1',
      rotationId,
      deviceId: devicePk,
      status: CredentialRotationStatus.pending_proof,
      pendingSecretHash: '$argon2id$pending',
      pendingAuthAt: new Date('2026-07-16T12:00:00Z'),
      connectedAt: new Date('2026-07-16T12:01:00Z'),
      proofHeartbeatAt: null,
      finalizePublishedAt: null,
      finalizedAt: null,
      ...overrides,
    };
  }

  describe('abort', () => {
    it('aborta antes de pending_finalize y limpia pending hash', async () => {
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(
        activeRow({ status: CredentialRotationStatus.pending_proof }),
      );

      const result = await service.abort(mqttDeviceId);
      expect(result.status).toBe('aborted');
      expect(mockPublisher.publishAbort).toHaveBeenCalled();
      const data = mockPrisma.deviceCredentialRotation.update.mock.calls[0][0].data;
      expect(data.pendingSecretHash).toBeNull();
      expect(data.status).toBe('aborted');
    });

    it('rechaza abort en pending_finalize (no retira B)', async () => {
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(
        activeRow({ status: CredentialRotationStatus.pending_finalize }),
      );

      await expect(service.abort(mqttDeviceId)).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrisma.deviceCredentialRotation.update).not.toHaveBeenCalled();
      expect(mockPublisher.publishAbort).not.toHaveBeenCalled();
    });
  });

  describe('verifyMqttDeviceSecret', () => {
    it('permite current siempre', async () => {
      const secret = 'current-secret';
      const hash = await argon2.hash(secret);
      const via = await service.verifyMqttDeviceSecret({
        devicePk,
        mqttDeviceId,
        currentSecretHash: hash,
        secret,
      });
      expect(via).toBe('current');
      expect(mockPrisma.deviceCredentialRotation.findFirst).not.toHaveBeenCalled();
    });

    it('permite pending solo en estados elegibles y setea pendingAuthAt', async () => {
      const secret = 'pending-secret';
      const pendingHash = await argon2.hash(secret);
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(
        activeRow({
          status: CredentialRotationStatus.pending_broker_cutover,
          pendingSecretHash: pendingHash,
          pendingAuthAt: null,
          connectedAt: null,
        }),
      );

      const via = await service.verifyMqttDeviceSecret({
        devicePk,
        mqttDeviceId,
        currentSecretHash: await argon2.hash('other'),
        secret,
      });
      expect(via).toBe('pending');
      expect(mockPrisma.deviceCredentialRotation.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ pendingAuthAt: expect.any(Date) }),
        }),
      );
    });

    it('deniega pending fuera de estados elegibles', async () => {
      const secret = 'pending-secret';
      const pendingHash = await argon2.hash(secret);
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(
        activeRow({
          status: CredentialRotationStatus.pending_device_save,
          pendingSecretHash: pendingHash,
          pendingAuthAt: null,
        }),
      );

      const via = await service.verifyMqttDeviceSecret({
        devicePk,
        mqttDeviceId,
        currentSecretHash: await argon2.hash('other'),
        secret,
      });
      expect(via).toBe('deny');
    });
  });

  describe('proof', () => {
    it('connected sin pendingAuthAt no avanza', async () => {
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(
        activeRow({ pendingAuthAt: null, connectedAt: null }),
      );
      const result = await service.handleConnected(mqttDeviceId, rotationId);
      expect(result.changed).toBe(false);
    });

    it('heartbeat anterior o igual a connectedAt no completa proof', async () => {
      const connectedAt = new Date('2026-07-16T12:01:00Z');
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(
        activeRow({ connectedAt }),
      );
      const result = await service.handleProofHeartbeat(
        mqttDeviceId,
        new Date('2026-07-16T12:00:30Z'),
      );
      expect(result.changed).toBe(false);
      expect(mockPublisher.publishFinalize).not.toHaveBeenCalled();
    });

    it('heartbeat válido avanza a pending_finalize y publica finalize', async () => {
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(activeRow());
      const result = await service.handleProofHeartbeat(
        mqttDeviceId,
        new Date('2026-07-16T12:02:00Z'),
      );
      expect(result.changed).toBe(true);
      expect(result.status).toBe('pending_finalize');
      expect(mockPublisher.publishFinalize).toHaveBeenCalledWith(mqttDeviceId, rotationId);
    });

    it('finalized duplicado es idempotente tras completed', async () => {
      mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          deviceCredentialRotation: {
            findFirst: jest.fn().mockResolvedValue(
              activeRow({ status: CredentialRotationStatus.completed, pendingSecretHash: null }),
            ),
            update: jest.fn(),
          },
          device: { update: jest.fn() },
        };
        return fn(tx);
      });

      const result = await service.handleFinalized(mqttDeviceId, rotationId);
      expect(result.changed).toBe(false);
      expect(result.status).toBe('completed');
    });

    it('finalized promueve pending a deviceSecret y completa', async () => {
      const pendingHash = '$argon2id$v=19$m=65536,t=3,p=4$pending';
      let deviceUpdate: Record<string, unknown> | undefined;
      let rotationUpdate: Record<string, unknown> | undefined;

      mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          deviceCredentialRotation: {
            findFirst: jest.fn().mockResolvedValue(
              activeRow({
                status: CredentialRotationStatus.pending_finalize,
                pendingSecretHash: pendingHash,
              }),
            ),
            update: jest.fn().mockImplementation(({ data }) => {
              rotationUpdate = data;
              return Promise.resolve({});
            }),
          },
          device: {
            update: jest.fn().mockImplementation(({ data }) => {
              deviceUpdate = data;
              return Promise.resolve({});
            }),
          },
        };
        return fn(tx);
      });

      const result = await service.handleFinalized(mqttDeviceId, rotationId);
      expect(result.changed).toBe(true);
      expect(result.status).toBe('completed');
      expect(deviceUpdate?.deviceSecret).toBe(pendingHash);
      expect(rotationUpdate?.pendingSecretHash).toBeNull();
      expect(rotationUpdate?.status).toBe('completed');
    });
  });

  describe('flag disabled con activo', () => {
    it('flag off bloquea start pero getStatus de activa funciona', async () => {
      configMap['credentialLifecycle.enabled'] = false;
      await expect(service.start(mqttDeviceId)).rejects.toBeInstanceOf(ForbiddenException);

      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue(
        activeRow({ status: CredentialRotationStatus.pending_proof }),
      );
      const status = await service.getStatus(mqttDeviceId);
      expect(status.rotationId).toBe(rotationId);
      expect(status.status).toBe('pending_proof');
      expect(JSON.stringify(status)).not.toMatch(/argon2|password|secret/i);
    });
  });
});

describe('CredentialLifecycleController — RBAC/tenant', () => {
  const deviceId = 'reactor-001';
  let controller: CredentialLifecycleController;
  let mockLifecycle: {
    start: jest.Mock;
    getStatus: jest.Mock;
    abort: jest.Mock;
  };
  let assertSpy: jest.SpyInstance;

  const adminActor = {
    id: 'u1',
    email: 'admin@t.com',
    role: Role.ADMIN,
    tenantId: 'tenant-a',
  };

  beforeEach(async () => {
    mockLifecycle = {
      start: jest.fn().mockResolvedValue({
        rotationId: 'bb'.repeat(16),
        status: 'pending_device_save',
        resumed: false,
        preparePublishedAt: new Date(),
        createdAt: new Date(),
      }),
      getStatus: jest.fn().mockResolvedValue({
        rotationId: 'bb'.repeat(16),
        status: 'pending_device_save',
      }),
      abort: jest.fn().mockResolvedValue({
        rotationId: 'bb'.repeat(16),
        status: 'aborted',
      }),
    };
    assertSpy = jest
      .spyOn(tenantUtils, 'assertTenantAccessToDevice')
      .mockResolvedValue(undefined);

    const moduleRef = await Test.createTestingModule({
      controllers: [CredentialLifecycleController],
      providers: [
        { provide: CredentialLifecycleService, useValue: mockLifecycle },
        { provide: PrismaService, useValue: {} },
        { provide: AuditService, useValue: { log: jest.fn() } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(TenantGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(CredentialLifecycleController);
  });

  afterEach(() => {
    assertSpy.mockRestore();
  });

  function mockReq() {
    return {
      headers: {},
      ip: '127.0.0.1',
      get: jest.fn().mockReturnValue(undefined),
    } as never;
  }

  it('start exige tenant access y no devuelve secret/hash', async () => {
    const body = await controller.start(deviceId, adminActor as never, mockReq());
    expect(assertSpy).toHaveBeenCalled();
    expect(mockLifecycle.start).toHaveBeenCalledWith(deviceId, adminActor.id);
    expect(body).toEqual(
      expect.objectContaining({
        rotationId: expect.any(String),
        status: 'pending_device_save',
      }),
    );
    expect(body).not.toHaveProperty('password');
    expect(body).not.toHaveProperty('pendingSecretHash');
    expect(JSON.stringify(body)).not.toMatch(/argon2/);
  });

  it('status y abort pasan por assertTenantAccessToDevice', async () => {
    await controller.statusActive(deviceId, adminActor as never);
    await controller.abortActive(deviceId, adminActor as never, mockReq());
    expect(assertSpy).toHaveBeenCalledTimes(2);
  });

  it('cross-tenant assert falla → no llama lifecycle', async () => {
    assertSpy.mockRejectedValueOnce(new NotFoundException('Device not found'));
    await expect(
      controller.start(deviceId, adminActor as never, mockReq()),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(mockLifecycle.start).not.toHaveBeenCalled();
  });
});

describe('DevicesController — hard-rotate público', () => {
  it('POST credentials/rotate responde Gone', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DevicesController],
      providers: [
        { provide: DevicesService, useValue: { rotateCredentials: jest.fn() } },
        { provide: AuditService, useValue: { log: jest.fn() } },
        { provide: PrismaService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(TenantGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    const controller = moduleRef.get(DevicesController);
    await expect(
      controller.rotateCredentials('reactor-001', { id: 'u' } as never, {} as never),
    ).rejects.toBeInstanceOf(GoneException);
  });
});
