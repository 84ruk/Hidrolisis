import {
  LIFECYCLE_MQTT_QOS,
  LIFECYCLE_MQTT_RETAIN,
  extractMqttDeviceIdFromCredentialsTopic,
  parseRotationId,
  topicCredentialsAbort,
  topicCredentialsCommit,
  topicCredentialsFinalize,
  topicCredentialsPrepare,
} from '../../src/credential-lifecycle/credential-lifecycle.topics';
import { UnconfiguredCredentialLifecyclePublisher } from '../../src/credential-lifecycle/credential-lifecycle.publisher';
import { MqttCredentialLifecyclePublisher } from '../../src/credential-lifecycle/mqtt-credential-lifecycle.publisher';
import { CredentialLifecycleService } from '../../src/credential-lifecycle/credential-lifecycle.service';
import { CREDENTIAL_LIFECYCLE_PUBLISHER } from '../../src/credential-lifecycle/credential-lifecycle.publisher';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CredentialRotationStatus } from '@prisma/client';
import { Logger } from '@nestjs/common';

describe('credential-lifecycle MQTT transport', () => {
  describe('topics', () => {
    it('usa QoS 1 y retain false', () => {
      expect(LIFECYCLE_MQTT_QOS).toBe(1);
      expect(LIFECYCLE_MQTT_RETAIN).toBe(false);
    });

    it('extrae deviceId del topic, no del payload', () => {
      expect(
        extractMqttDeviceIdFromCredentialsTopic('reactor/reactor-001/credentials/saved'),
      ).toBe('reactor-001');
      expect(
        extractMqttDeviceIdFromCredentialsTopic('reactor/evil/credentials/saved'),
      ).toBe('evil');
      expect(extractMqttDeviceIdFromCredentialsTopic('reactor/x/credentials')).toBeNull();
    });

    it('parseRotationId valida hex32 y ignora basura', () => {
      expect(parseRotationId({ rotationId: 'aa'.repeat(16) })).toBe('aa'.repeat(16));
      expect(parseRotationId({ rotationId: 'AA'.repeat(16) })).toBe('aa'.repeat(16));
      expect(parseRotationId({ rotationId: 'short' })).toBeNull();
      expect(parseRotationId({ deviceId: 'reactor-001' })).toBeNull();
    });
  });

  describe('UnconfiguredCredentialLifecyclePublisher', () => {
    const pub = new UnconfiguredCredentialLifecyclePublisher();

    it.each(['publishPrepare', 'publishCommit', 'publishFinalize', 'publishAbort'] as const)(
      '%s falla explícitamente (nunca éxito)',
      async (method) => {
        await expect(
          (pub[method] as (a?: string, b?: string, c?: string) => Promise<void>)(
            'reactor-001',
            'aa'.repeat(16),
            'secret',
          ),
        ).rejects.toThrow(/not configured/);
      },
    );
  });

  describe('MqttCredentialLifecyclePublisher', () => {
    it('publica prepare/commit/finalize/abort con qos 1 retain false', async () => {
      const publish = jest.fn();
      const mqtt = { publish } as unknown as import('../../src/mqtt/mqtt.service').MqttService;
      const adapter = new MqttCredentialLifecyclePublisher(mqtt);
      const rotationId = 'ab'.repeat(16);

      await adapter.publishPrepare('reactor-001', rotationId, 'deadbeef');
      await adapter.publishCommit('reactor-001', rotationId);
      await adapter.publishFinalize('reactor-001', rotationId);
      await adapter.publishAbort('reactor-001', rotationId, 'test');

      expect(publish).toHaveBeenCalledTimes(4);
      for (const call of publish.mock.calls) {
        expect(call[2]).toEqual({ qos: 1, retain: false });
      }
      expect(publish.mock.calls[0][0]).toBe(topicCredentialsPrepare('reactor-001'));
      expect(JSON.parse(publish.mock.calls[0][1] as string)).toEqual({
        rotationId,
        password: 'deadbeef',
      });
      expect(publish.mock.calls[1][0]).toBe(topicCredentialsCommit('reactor-001'));
      expect(publish.mock.calls[2][0]).toBe(topicCredentialsFinalize('reactor-001'));
      expect(publish.mock.calls[3][0]).toBe(topicCredentialsAbort('reactor-001'));
    });

    it('no loguea el password en prepare', async () => {
      const publish = jest.fn();
      const mqtt = { publish } as unknown as import('../../src/mqtt/mqtt.service').MqttService;
      const adapter = new MqttCredentialLifecyclePublisher(mqtt);
      const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const password = 'super-secret-password-value';

      await adapter.publishPrepare('reactor-001', 'cd'.repeat(16), password);

      for (const call of logSpy.mock.calls) {
        expect(String(call[0])).not.toContain(password);
      }
      logSpy.mockRestore();
    });
  });

  describe('handleSaved → commit', () => {
    const mqttDeviceId = 'reactor-001';
    const devicePk = 'cuid-1';
    const rotationId = 'ef'.repeat(16);

    let service: CredentialLifecycleService;
    let mockPrisma: {
      device: { findUnique: jest.Mock };
      deviceCredentialRotation: { findFirst: jest.Mock; update: jest.Mock };
      $transaction: jest.Mock;
    };
    let mockPublisher: {
      publishPrepare: jest.Mock;
      publishCommit: jest.Mock;
      publishFinalize: jest.Mock;
      publishAbort: jest.Mock;
    };

    beforeEach(async () => {
      mockPrisma = {
        device: { findUnique: jest.fn().mockResolvedValue({ id: devicePk }) },
        deviceCredentialRotation: {
          findFirst: jest.fn(),
          update: jest.fn().mockImplementation(({ data }) =>
            Promise.resolve({ status: data.status }),
          ),
        },
        $transaction: jest.fn(),
      };
      mockPublisher = {
        publishPrepare: jest.fn(),
        publishCommit: jest.fn().mockResolvedValue(undefined),
        publishFinalize: jest.fn(),
        publishAbort: jest.fn(),
      };

      const moduleRef = await Test.createTestingModule({
        providers: [
          CredentialLifecycleService,
          { provide: PrismaService, useValue: mockPrisma },
          { provide: ConfigService, useValue: { get: () => true } },
          { provide: CREDENTIAL_LIFECYCLE_PUBLISHER, useValue: mockPublisher },
        ],
      }).compile();
      service = moduleRef.get(CredentialLifecycleService);
    });

    it('saved avanza a pending_proof y publica commit', async () => {
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue({
        id: 'row-1',
        rotationId,
        deviceId: devicePk,
        status: CredentialRotationStatus.pending_device_save,
        pendingAuthAt: null,
        connectedAt: null,
        finalizedAt: null,
      });

      const result = await service.handleSaved(mqttDeviceId, rotationId, 'saved');

      expect(result.changed).toBe(true);
      expect(result.status).toBe('pending_proof');
      expect(mockPublisher.publishCommit).toHaveBeenCalledWith(mqttDeviceId, rotationId);
      expect(mockPrisma.deviceCredentialRotation.update).toHaveBeenCalled();
    });

    it('replay saved es idempotente sin segundo commit si ya en pending_proof', async () => {
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue({
        id: 'row-1',
        rotationId,
        deviceId: devicePk,
        status: CredentialRotationStatus.pending_proof,
        pendingAuthAt: null,
        connectedAt: null,
        finalizedAt: null,
      });

      const result = await service.handleSaved(mqttDeviceId, rotationId, 'saved');
      expect(result.changed).toBe(false);
      expect(mockPublisher.publishCommit).not.toHaveBeenCalled();
    });

    it('connected sin pendingAuthAt no avanza', async () => {
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue({
        id: 'row-1',
        rotationId,
        deviceId: devicePk,
        status: CredentialRotationStatus.pending_proof,
        pendingAuthAt: null,
        connectedAt: null,
        finalizedAt: null,
      });

      const result = await service.handleConnected(mqttDeviceId, rotationId);
      expect(result.changed).toBe(false);
      expect(mockPrisma.deviceCredentialRotation.update).not.toHaveBeenCalled();
    });

    it('finalized en pending_finalize promueve hash y completa', async () => {
      const pendingHash = '$argon2id$pending';
      mockPrisma.deviceCredentialRotation.findFirst.mockResolvedValue({
        id: 'row-1',
        rotationId,
        deviceId: devicePk,
        status: CredentialRotationStatus.pending_finalize,
        pendingSecretHash: pendingHash,
        pendingAuthAt: new Date(),
        connectedAt: new Date(),
        finalizedAt: null,
      });
      mockPrisma.$transaction = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          deviceCredentialRotation: {
            findFirst: mockPrisma.deviceCredentialRotation.findFirst,
            update: jest.fn().mockResolvedValue({}),
          },
          device: {
            update: jest.fn().mockResolvedValue({}),
          },
        };
        return fn(tx);
      });

      const result = await service.handleFinalized(mqttDeviceId, rotationId);
      expect(result.changed).toBe(true);
      expect(result.status).toBe('completed');
    });
  });
});
