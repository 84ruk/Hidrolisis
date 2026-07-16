/**
 * Tests unitarios ProvisionService — F3A consume→rotate.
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
import { signClaimV1 } from '../../src/provision/claim-token.utils';

const mockPrisma = {
  device: {
    findFirst: jest.fn(),
    updateMany: jest.fn(),
    update: jest.fn(),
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

function makeDto(overrides: Partial<ProvisionDeviceDto> = {}): ProvisionDeviceDto {
  return {
    claimToken: 'ABCD1234',
    macAddress: 'AA:BB:CC:DD:EE:FF',
    ...overrides,
  };
}

function makeCandidate(overrides = {}) {
  const expiresAt = new Date(Date.now() + 60_000);
  return {
    id: 'db-uuid-1',
    deviceId: 'reactor-001',
    isAllowed: true,
    macAddress: null,
    provisioningCodeExpiresAt: expiresAt,
    provisioningBoundMac: null as string | null,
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

describe('ProvisionService F3A', () => {
  let service: ProvisionService;

  beforeEach(async () => {
    jest.clearAllMocks();
    delete configMap['provisioning.claimSecret'];
    configMap['provisioning.claimStrict'] = false;

    const module = await Test.createTestingModule({
      providers: [
        ProvisionService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: DevicesService, useValue: mockDevices },
        { provide: AuditService, useValue: mockAudit },
        { provide: ConfigService, useValue: mockConfig },
      ],
    }).compile();

    service = module.get(ProvisionService);
  });

  it('consume updateMany antes de rotateCredentials', async () => {
    const order: string[] = [];
    mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
    mockPrisma.device.updateMany.mockImplementation(async () => {
      order.push('consume');
      return { count: 1 };
    });
    mockDevices.rotateCredentials.mockImplementation(async () => {
      order.push('rotate');
      return { deviceId: 'reactor-001', secret: 'sec', rotatedAt: new Date() };
    });

    await service.provision(makeDto(), '127.0.0.1');
    expect(order).toEqual(['consume', 'rotate']);
  });

  it('no rota si consume.count===0', async () => {
    mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
    mockPrisma.device.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.provision(makeDto())).rejects.toThrow(UnauthorizedException);
    expect(mockDevices.rotateCredentials).not.toHaveBeenCalled();
  });

  it('concurrencia: un éxito y una sola rotación efectiva por ganador', async () => {
    mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
    mockPrisma.device.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    mockDevices.rotateCredentials.mockResolvedValue({
      deviceId: 'reactor-001',
      secret: 's',
      rotatedAt: new Date(),
    });

    const [r1, r2] = await Promise.allSettled([
      service.provision(makeDto(), '127.0.0.1'),
      service.provision(makeDto(), '127.0.0.2'),
    ]);

    expect(r1.status).toBe('fulfilled');
    expect(r2.status).toBe('rejected');
    expect(mockDevices.rotateCredentials).toHaveBeenCalledTimes(1);
  });

  it('rotate falla tras consume → BACKEND_UNAVAILABLE sin reactivar', async () => {
    mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
    mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });
    mockDevices.rotateCredentials.mockRejectedValue(new Error('emqx down'));

    try {
      await service.provision(makeDto());
      throw new Error('expected 503');
    } catch (e: unknown) {
      expect(e).toBeInstanceOf(ServiceUnavailableException);
      expect(getErrorCode(e)).toBe(ProvisionErrorCode.BACKEND_UNAVAILABLE);
    }
    expect(mockPrisma.device.updateMany).toHaveBeenCalledTimes(1);
  });

  describe('strict', () => {
    const secret = 'unit-test-claim-secret-32chars-min!!';
    const mac = 'AA:BB:CC:DD:EE:FF';

    beforeEach(() => {
      configMap['provisioning.claimSecret'] = secret;
      configMap['provisioning.claimStrict'] = true;
    });

    it('unifica device no autorizado como TOKEN_INVALID 401', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(
        makeCandidate({ isAllowed: false, provisioningBoundMac: mac }),
      );

      try {
        await service.provision(makeDto({ macAddress: mac }));
      } catch (e: unknown) {
        expect(e).toBeInstanceOf(UnauthorizedException);
        expect(getErrorCode(e)).toBe(ProvisionErrorCode.TOKEN_INVALID);
      }
      expect(mockDevices.rotateCredentials).not.toHaveBeenCalled();
    });

    it('unifica expiry como TOKEN_INVALID', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(
        makeCandidate({
          provisioningBoundMac: mac,
          provisioningCodeExpiresAt: new Date(Date.now() - 1000),
        }),
      );
      try {
        await service.provision(makeDto({ macAddress: mac }));
      } catch (e: unknown) {
        expect(getErrorCode(e)).toBe(ProvisionErrorCode.TOKEN_INVALID);
      }
    });

    it('v1 válido + boundMac → consume con provisioningBoundMac exacto + rotate', async () => {
      const expiresAt = new Date(Date.now() + 120_000);
      const expiresAtUnix = Math.floor(expiresAt.getTime() / 1000);
      const wire = signClaimV1('ABCD2345', secret, 'reactor-001', mac, expiresAtUnix);

      mockPrisma.device.findFirst.mockResolvedValue(
        makeCandidate({
          provisioningBoundMac: mac,
          provisioningCodeExpiresAt: expiresAt,
        }),
      );
      mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });
      mockDevices.rotateCredentials.mockResolvedValue({
        deviceId: 'reactor-001',
        secret: 'mqtt-secret',
        rotatedAt: new Date(),
      });

      const result = await service.provision(
        makeDto({ claimToken: wire, macAddress: mac }),
      );
      expect(result.mqttPassword).toBe('mqtt-secret');
      expect(mockPrisma.device.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            provisioningBoundMac: mac,
          }),
        }),
      );
      expect(mockPrisma.device.updateMany.mock.calls[0][0].where.OR).toBeUndefined();
      expect(mockDevices.rotateCredentials).toHaveBeenCalledTimes(1);
    });

    it('legacy rechazado en strict', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(
        makeCandidate({ provisioningBoundMac: mac }),
      );
      await expect(
        service.provision(makeDto({ macAddress: mac })),
      ).rejects.toThrow(UnauthorizedException);
      expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
    });
  });

  it('legacy sin secret: éxito', async () => {
    mockPrisma.device.findFirst.mockResolvedValue(makeCandidate());
    mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });
    mockDevices.rotateCredentials.mockResolvedValue({
      deviceId: 'reactor-001',
      secret: 's',
      rotatedAt: new Date(),
    });
    const result = await service.provision(makeDto());
    expect(result.deviceId).toBe('reactor-001');
    expect(mockPrisma.device.updateMany.mock.calls[0][0].where.OR).toBeDefined();
  });
});
