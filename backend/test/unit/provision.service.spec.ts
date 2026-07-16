/**
 * Tests unitarios de ProvisionService.
 *
 * Cubre:
 *   - Provisioning exitoso sin MAC binding (sin deviceId en el request)
 *   - Provisioning exitoso con MAC binding coincidente
 *   - Rechazo cuando el claim token es inválido (findFirst retorna null)
 *   - Rechazo genérico — no revela el motivo
 *   - Atomicidad paso 2: si updateMany retorna count=0, se rechaza
 *   - Dos requests concurrentes: solo el primero tiene éxito
 *   - El deviceId se toma de la BD, no del request del cliente
 *   - El payload de respuesta incluye identidad real y credenciales MQTT correctas
 */
import { Test } from '@nestjs/testing';
import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ProvisionService } from '../../src/provision/provision.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { DevicesService } from '../../src/devices/devices.service';
import { AuditService } from '../../src/audit/audit.service';
import { ConfigService } from '@nestjs/config';
import {
  ProvisionDeviceDto,
  ProvisionErrorCode,
} from '../../src/provision/provision.dto';
import { computeClaimSignature } from '../../src/provision/claim-token.utils';

// ── Mocks ────────────────────────────────────────────────────────────────────

const mockPrisma = {
  device: {
    findFirst:  jest.fn(),
    updateMany: jest.fn(),
    update:     jest.fn(),
  },
};

const mockDevices = {
  rotateCredentials: jest.fn(),
};

const mockAudit = {
  log: jest.fn(),
};

const configMap: Record<string, unknown> = {
  'mqtt.deviceHost': 'broker.test',
  'mqtt.devicePort': 1883,
  'provisioning.claimStrict': false,
};

const mockConfig = {
  get: jest.fn((key: string) => configMap[key]),
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeDto(overrides: Partial<ProvisionDeviceDto> = {}): ProvisionDeviceDto {
  return {
    // Sin deviceId — el cliente ya no necesita enviarlo
    claimToken: 'ABCD1234',
    macAddress: 'AA:BB:CC:DD:EE:FF',
    ...overrides,
  };
}

/** Simula el candidato devuelto por findFirst en paso 1 */
function makeCandidate(overrides = {}) {
  return {
    id: 'db-uuid-1',
    deviceId: 'reactor-001',
    isAllowed: true,
    macAddress: null,
    provisioningCodeExpiresAt: new Date(Date.now() + 60_000),
    provisioningBoundMac: null,
    ...overrides,
  };
}

function getErrorCode(error: unknown): string | undefined {
  if (
    error instanceof UnauthorizedException ||
    error instanceof ForbiddenException ||
    error instanceof ServiceUnavailableException
  ) {
    const response = error.getResponse();
    if (typeof response === 'object' && response !== null && 'code' in response) {
      return String((response as { code: string }).code);
    }
  }
  return undefined;
}

// ── Suite ────────────────────────────────────────────────────────────────────

describe('ProvisionService', () => {
  let service: ProvisionService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module = await Test.createTestingModule({
      providers: [
        ProvisionService,
        { provide: PrismaService,  useValue: mockPrisma },
        { provide: DevicesService, useValue: mockDevices },
        { provide: AuditService,   useValue: mockAudit },
        { provide: ConfigService,  useValue: mockConfig },
      ],
    }).compile();

    service = module.get(ProvisionService);
  });

  // ── Provisioning exitoso ───────────────────────────────────────────────────

  describe('provision — casos de éxito', () => {
    it('retorna credenciales MQTT cuando el claim token es válido (sin MAC binding, sin deviceId en request)', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
      mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });
      mockDevices.rotateCredentials.mockResolvedValue({
        deviceId:  'reactor-001',
        secret:    'supersecret',
        rotatedAt: new Date(),
      });

      const result = await service.provision(makeDto(), '127.0.0.1');

      expect(result).toMatchObject({
        deviceId: 'reactor-001',
        mqttHost: 'broker.test',
        mqttPort: 1883,
        mqttUsername: 'reactor-001',  // deviceId viene de la BD, no del request
        mqttPassword: 'supersecret',
      });
      expect(mockDevices.rotateCredentials).toHaveBeenCalledWith('reactor-001');
    });

    it('el deviceId en la respuesta proviene de la BD, no del request del cliente', async () => {
      // Verificación explícita: aunque el request no tiene deviceId,
      // la respuesta contiene el deviceId del dispositivo registrado en la BD.
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate({ id: 'uuid-2', deviceId: 'reactor-007' }));
      mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });
      mockDevices.rotateCredentials.mockResolvedValue({
        deviceId:  'reactor-007',
        secret:    'secret7',
        rotatedAt: new Date(),
      });

      const result = await service.provision(makeDto(), '127.0.0.1');
      expect(result.deviceId).toBe('reactor-007');
      expect(result.mqttUsername).toBe('reactor-007');
    });

    it('actualiza el MAC del device en la BD cuando se envía macAddress', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
      mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });
      mockDevices.rotateCredentials.mockResolvedValue({
        deviceId:  'reactor-001',
        secret:    'newsecret',
        rotatedAt: new Date(),
      });

      await service.provision(
        makeDto({ macAddress: 'AA:BB:CC:DD:EE:FF' }),
        '127.0.0.1',
      );

      // El updateMany debe incluir macAddress en data cuando se proporciona
      expect(mockPrisma.device.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ macAddress: 'AA:BB:CC:DD:EE:FF' }),
        }),
      );
    });

    it('registra auditoría tras provisioning exitoso', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
      mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });
      mockDevices.rotateCredentials.mockResolvedValue({
        deviceId:  'reactor-001',
        secret:    'sec',
        rotatedAt: new Date(),
      });

      await service.provision(makeDto(), '10.0.0.1');

      expect(mockAudit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action:    'device.provisioned',
          entity:    'Device',
          entityId:  'reactor-001',
          ipAddress: '10.0.0.1',
        }),
      );
    });
  });

  // ── Rechazo en paso 1 (findFirst) ─────────────────────────────────────────

  describe('provision — rechazo en paso 1 (no existe candidato)', () => {
    it('lanza UnauthorizedException cuando findFirst retorna null (claim token inválido)', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(null);

      await expect(
        service.provision(makeDto(), '127.0.0.1'),
      ).rejects.toThrow(UnauthorizedException);

      // No debe llegar al paso 2
      expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
      expect(mockDevices.rotateCredentials).not.toHaveBeenCalled();
    });

    it('devuelve código estable TOKEN_INVALID cuando no existe candidato', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(null);

      let errorCode = '';
      try {
        await service.provision(makeDto({ macAddress: 'FF:EE:DD:CC:BB:AA' }), '127.0.0.1');
      } catch (e: unknown) {
        errorCode = getErrorCode(e) ?? '';
      }

      expect(errorCode).toBe(ProvisionErrorCode.TOKEN_INVALID);
    });

    it('devuelve código estable TOKEN_EXPIRED cuando el claim token expiró', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate({
        provisioningCodeExpiresAt: new Date(Date.now() - 60_000),
      }));

      await expect(service.provision(makeDto(), '127.0.0.1')).rejects.toThrow(UnauthorizedException);

      try {
        await service.provision(makeDto(), '127.0.0.1');
      } catch (e: unknown) {
        expect(getErrorCode(e)).toBe(ProvisionErrorCode.TOKEN_EXPIRED);
      }
      expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
      expect(mockDevices.rotateCredentials).not.toHaveBeenCalled();
    });

    it('devuelve código estable DEVICE_NOT_AUTHORIZED cuando el device no está aprobado', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate({ isAllowed: false }));

      await expect(service.provision(makeDto(), '127.0.0.1')).rejects.toThrow(ForbiddenException);

      try {
        await service.provision(makeDto(), '127.0.0.1');
      } catch (e: unknown) {
        expect(getErrorCode(e)).toBe(ProvisionErrorCode.DEVICE_NOT_AUTHORIZED);
      }
      expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
      expect(mockDevices.rotateCredentials).not.toHaveBeenCalled();
    });

    it('devuelve DEVICE_NOT_AUTHORIZED cuando el MAC binding no coincide', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate({
        provisioningBoundMac: '11:22:33:44:55:66',
      }));

      try {
        await service.provision(makeDto({ macAddress: 'AA:BB:CC:DD:EE:FF' }), '127.0.0.1');
      } catch (e: unknown) {
        expect(getErrorCode(e)).toBe(ProvisionErrorCode.DEVICE_NOT_AUTHORIZED);
      }

      expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
      expect(mockDevices.rotateCredentials).not.toHaveBeenCalled();
    });

    it('el updateMany incluye la condición OR de MAC binding', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
      mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });
      mockDevices.rotateCredentials.mockResolvedValue({
        deviceId: 'reactor-001', secret: 's', rotatedAt: new Date(),
      });

      await service.provision(makeDto({ macAddress: 'AA:BB:CC:DD:EE:FF' }), '127.0.0.1');

      const callArgs = mockPrisma.device.updateMany.mock.calls[0][0] as {
        where: { OR: Array<{ provisioningBoundMac: string | null }> };
      };
      expect(callArgs.where.OR).toBeDefined();
      expect(callArgs.where.OR).toEqual(
        expect.arrayContaining([
          { provisioningBoundMac: null },
          { provisioningBoundMac: 'AA:BB:CC:DD:EE:FF' },
        ]),
      );
    });
  });

  // ── Rechazo en paso 2 (updateMany) ────────────────────────────────────────

  describe('provision — rechazo en consumo (updateMany)', () => {
    it('lanza UnauthorizedException si updateMany retorna count=0 tras rotación', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
      mockDevices.rotateCredentials.mockResolvedValue({
        deviceId: 'reactor-001', secret: 's', rotatedAt: new Date(),
      });
      mockPrisma.device.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.provision(makeDto(), '127.0.0.1'),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockDevices.rotateCredentials).toHaveBeenCalledTimes(1);
    });

    it('el updateMany incluye id Y hash en where (protección TOCTOU)', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
      mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });
      mockDevices.rotateCredentials.mockResolvedValue({
        deviceId: 'reactor-001', secret: 's', rotatedAt: new Date(),
      });

      await service.provision(makeDto({ claimToken: 'ABCD1234' }), '127.0.0.1');

      // El paso 2 debe incluir tanto id como provisioningCodeHash en el where
      // para que si otro request consumió el token entre pasos 1 y 2, falle.
      const callArgs = mockPrisma.device.updateMany.mock.calls[0][0] as {
        where: { id: string; provisioningCodeHash: string };
        data:  { provisioningCodeHash: null; provisioningBoundMac: null };
      };
      expect(callArgs.where.id).toBe('db-uuid-1');
      expect(callArgs.where.provisioningCodeHash).toBeDefined();
      expect(callArgs.data.provisioningCodeHash).toBeNull();
      expect(callArgs.data.provisioningBoundMac).toBeNull();
    });
  });

  // ── Atomicidad ante concurrencia ──────────────────────────────────────────

  describe('provision — concurrencia', () => {
    it('dos requests con el mismo claim token: solo el primero tiene éxito', async () => {
      // Ambos pasan el findFirst (ambos ven el dispositivo antes de que se consuma)
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
      // El primero consume el token (count=1), el segundo llega tarde (count=0)
      mockPrisma.device.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });
      mockDevices.rotateCredentials.mockResolvedValue({
        deviceId: 'reactor-001', secret: 's', rotatedAt: new Date(),
      });

      const [result1, result2] = await Promise.allSettled([
        service.provision(makeDto(), '127.0.0.1'),
        service.provision(makeDto(), '127.0.0.2'),
      ]);

      expect(result1.status).toBe('fulfilled');
      expect(result2.status).toBe('rejected');
      if (result2.status === 'rejected') {
        expect(result2.reason).toBeInstanceOf(UnauthorizedException);
      }
      // Ambos pueden rotar; solo el primero en consumir el token obtiene éxito.
      expect(mockDevices.rotateCredentials).toHaveBeenCalledTimes(2);
      expect(mockPrisma.device.updateMany).toHaveBeenCalledTimes(2);
    });
  });

  describe('provision — dependencias backend', () => {
    it('devuelve BACKEND_UNAVAILABLE si falla la rotación sin consumir el token', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
      mockDevices.rotateCredentials.mockRejectedValue(new Error('emqx unavailable'));

      try {
        await service.provision(makeDto(), '127.0.0.1');
        throw new Error('expected ServiceUnavailableException');
      } catch (e: unknown) {
        expect(e).toBeInstanceOf(ServiceUnavailableException);
        expect(getErrorCode(e)).toBe(ProvisionErrorCode.BACKEND_UNAVAILABLE);
      }

      expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
      expect(mockDevices.rotateCredentials).toHaveBeenCalledTimes(1);
    });
  });

  describe('provision — HMAC (F3)', () => {
    const secret = 'unit-test-claim-secret-min-16';

    beforeEach(() => {
      configMap['provisioning.claimSecret'] = secret;
      configMap['provisioning.claimStrict'] = false;
    });

    afterEach(() => {
      delete configMap['provisioning.claimSecret'];
      configMap['provisioning.claimStrict'] = false;
    });

    it('rechaza firma inválida cuando CLAIM_SECRET está activo', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());

      const badSig = computeClaimSignature('ABCD1234', secret, '11:22:33:44:55:66');
      await expect(
        service.provision(
          makeDto({ claimToken: `ABCD1234.${badSig}` }),
          '127.0.0.1',
        ),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
      expect(mockDevices.rotateCredentials).not.toHaveBeenCalled();
    });

    it('en strict rechaza token legacy sin firma', async () => {
      configMap['provisioning.claimStrict'] = true;
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());

      await expect(service.provision(makeDto(), '127.0.0.1')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
      expect(mockDevices.rotateCredentials).not.toHaveBeenCalled();
    });

    it('en strict unifica errores de token expirado como TOKEN_INVALID', async () => {
      configMap['provisioning.claimStrict'] = true;
      mockPrisma.device.findFirst.mockResolvedValue(makeCandidate({
        provisioningCodeExpiresAt: new Date(Date.now() - 60_000),
      }));

      try {
        await service.provision(makeDto(), '127.0.0.1');
      } catch (e: unknown) {
        expect(getErrorCode(e)).toBe(ProvisionErrorCode.TOKEN_INVALID);
      }
    });
  });
});
