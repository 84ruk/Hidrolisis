/**
 * Tests unitarios de MQTT ACLs multi-tenant (F5-C).
 *
 * Cubre:
 *   - Auth: device con tenant ACTIVE → permitido
 *   - Auth: device con tenant SUSPENDED → denegado
 *   - Auth: device con tenant DELETED → denegado
 *   - Auth: device sin tenant asignado → comportamiento normal (sin restricción de tenant)
 *   - Auth: device no encontrado → denegado
 *   - Auth: device con secret inválido → denegado
 *   - ACL: backend user → acceso total
 *   - ACL: device → solo su namespace reactor/{deviceId}/*
 */

import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MqttAuthController } from '../../src/mqtt/mqtt-auth.controller';
import { PrismaService } from '../../src/prisma/prisma.service';
import { CredentialLifecycleService } from '../../src/credential-lifecycle/credential-lifecycle.service';
import * as argon2 from 'argon2';

// ── Mocks ────────────────────────────────────────────────────────────────────

const mockPrisma = {
  device: {
    findUnique: jest.fn(),
  },
  deviceCredentialRotation: {
    findFirst: jest.fn(),
    update: jest.fn(),
  },
};

const configMap: Record<string, string | undefined> = {
  'mqtt.username':       'backend-server',
  'mqtt.password':       'backend-pass',
  'mqtt.httpAuthSecret': undefined, // deshabilitado para tests unitarios
  'credentialLifecycle.enabled': 'true',
};

const mockConfig = {
  get: jest.fn((key: string) => configMap[key]),
};

const mockLifecycle = {
  verifyMqttDeviceSecret: jest.fn(),
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeDevice(overrides: {
  id?: string;
  isAllowed?: boolean;
  deviceSecret?: string | null;
  tenantId?: string | null;
  tenantStatus?: string;
}) {
  return {
    id:           overrides.id           ?? 'cuid-1',
    isAllowed:    overrides.isAllowed    ?? true,
    deviceSecret: overrides.deviceSecret ?? null,
    tenantId:     overrides.tenantId     ?? null,
    tenant: overrides.tenantId
      ? { status: overrides.tenantStatus ?? 'ACTIVE', slug: 'test-tenant' }
      : null,
  };
}

async function stubCurrentAuth() {
  mockLifecycle.verifyMqttDeviceSecret.mockImplementation(
    async (input: { currentSecretHash: string | null; secret: string }) => {
      if (!input.currentSecretHash) return 'deny';
      try {
        const ok = await argon2.verify(input.currentSecretHash, input.secret);
        return ok ? 'current' : 'deny';
      } catch {
        return 'deny';
      }
    },
  );
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('MqttAuthController — tenant ACL (F5-C)', () => {
  let controller: MqttAuthController;

  beforeEach(async () => {
    jest.clearAllMocks();
    await stubCurrentAuth();

    const moduleRef = await Test.createTestingModule({
      controllers: [MqttAuthController],
      providers: [
        { provide: PrismaService,  useValue: mockPrisma },
        { provide: ConfigService,  useValue: mockConfig },
        { provide: CredentialLifecycleService, useValue: mockLifecycle },
      ],
    }).compile();

    controller = moduleRef.get(MqttAuthController);
  });

  // ── Auth: tenant status ────────────────────────────────────────────────────

  describe('authenticateClient — tenant status', () => {
    it('permite device con tenant ACTIVE y secret correcto', async () => {
      const secret = 'valid-secret-abc123';
      const hashed = await argon2.hash(secret);

      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true, deviceSecret: hashed, tenantId: 't-1', tenantStatus: 'ACTIVE' }),
      );

      const result = await (controller as any).authenticateDevice('reactor-001', secret);
      expect(result).toEqual({ result: 'allow' });
    });

    it('deniega device con tenant SUSPENDED', async () => {
      const secret = 'valid-secret-abc123';
      const hashed = await argon2.hash(secret);

      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true, deviceSecret: hashed, tenantId: 't-2', tenantStatus: 'SUSPENDED' }),
      );

      const result = await (controller as any).authenticateDevice('reactor-002', secret);
      expect(result).toEqual({ result: 'deny' });
    });

    it('deniega device con tenant DELETED', async () => {
      const secret = 'valid-secret-abc123';
      const hashed = await argon2.hash(secret);

      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true, deviceSecret: hashed, tenantId: 't-3', tenantStatus: 'DELETED' }),
      );

      const result = await (controller as any).authenticateDevice('reactor-003', secret);
      expect(result).toEqual({ result: 'deny' });
    });

    it('permite device sin tenant asignado si secret es correcto', async () => {
      const secret = 'valid-secret-abc123';
      const hashed = await argon2.hash(secret);

      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true, deviceSecret: hashed, tenantId: null }),
      );

      const result = await (controller as any).authenticateDevice('reactor-004', secret);
      expect(result).toEqual({ result: 'allow' });
    });

    it('deniega device no encontrado', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);

      const result = await (controller as any).authenticateDevice('unknown', 'any');
      expect(result).toEqual({ result: 'deny' });
    });

    it('deniega device con secret incorrecto aunque tenant sea ACTIVE', async () => {
      const hashed = await argon2.hash('correct-secret');

      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true, deviceSecret: hashed, tenantId: 't-1', tenantStatus: 'ACTIVE' }),
      );

      const result = await (controller as any).authenticateDevice('reactor-001', 'wrong-secret');
      expect(result).toEqual({ result: 'deny' });
    });

    it('deniega device no aprobado (isAllowed=false)', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: false, deviceSecret: 'hash', tenantId: 't-1', tenantStatus: 'ACTIVE' }),
      );

      const result = await (controller as any).authenticateDevice('reactor-blocked', 'any');
      expect(result).toEqual({ result: 'deny' });
    });
  });

  // ── Auth: backend user ────────────────────────────────────────────────────

  describe('authenticateClient — backend user', () => {
    it('permite al usuario backend con password correcto', async () => {
      const result = await controller.authenticateClient({
        username: 'backend-server',
        password: 'backend-pass',
      });
      expect(result).toEqual({ result: 'allow' });
    });

    it('deniega al usuario backend con password incorrecto', async () => {
      const result = await controller.authenticateClient({
        username: 'backend-server',
        password: 'wrong',
      });
      expect(result).toEqual({ result: 'deny' });
    });
  });

  // ── ACL: namespace isolation ───────────────────────────────────────────────

  describe('checkAcl — namespace isolation', () => {
    it('backend user puede publicar en cualquier topic', () => {
      const result = controller.checkAcl({
        username: 'backend-server',
        topic:    'reactor/any-device/telemetry',
        action:   'publish',
      });
      expect(result).toEqual({ result: 'allow' });
    });

    it('device puede publicar en su propio namespace', () => {
      const result = controller.checkAcl({
        username: 'reactor-001',
        topic:    'reactor/reactor-001/telemetry',
        action:   'publish',
      });
      expect(result).toEqual({ result: 'allow' });
    });

    it('device puede suscribirse a su propio namespace', () => {
      const result = controller.checkAcl({
        username: 'reactor-001',
        topic:    'reactor/reactor-001/config',
        action:   'subscribe',
      });
      expect(result).toEqual({ result: 'allow' });
    });

    it('device NO puede acceder al namespace de otro device', () => {
      const result = controller.checkAcl({
        username: 'reactor-001',
        topic:    'reactor/reactor-002/telemetry',
        action:   'publish',
      });
      expect(result).toEqual({ result: 'deny' });
    });

    it('device NO puede suscribirse a topics fuera de su namespace', () => {
      const result = controller.checkAcl({
        username: 'reactor-001',
        topic:    'system/alerts',
        action:   'subscribe',
      });
      expect(result).toEqual({ result: 'deny' });
    });
  });
});
