/**
 * T053 — claim atómico respeta pause; reutiliza updateId (sin segundo deploy).
 */
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { OtaRolloutStatus } from '@prisma/client';
import { OtaService } from '../../src/ota/ota.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';

describe('OtaService.claimNextMembershipAtomic (T053 pause/idempotency)', () => {
  const tx = {
    $queryRaw: jest.fn(),
    otaRolloutMembership: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };

  let service: OtaService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        OtaService,
        { provide: PrismaService, useValue: prisma },
        { provide: MqttService, useValue: { publish: jest.fn() } },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => {
              if (key === 'ota.baseUrl') return 'http://localhost:3001';
              if (key === 'JWT_SECRET') return 'test-jwt-secret-for-claim-pause';
              if (key === 'NODE_ENV') return 'test';
              return undefined;
            },
          },
        },
      ],
    }).compile();
    service = module.get(OtaService);
  });

  it('PAUSED → null (no claim / no create)', async () => {
    tx.$queryRaw.mockResolvedValue([
      {
        status: OtaRolloutStatus.PAUSED,
        current_wave: 'W0',
        max_in_flight: 1,
        firmware_id: 'fw1',
      },
    ]);
    const r = await service.claimNextMembershipAtomic('roll-1');
    expect(r).toBeNull();
    expect(tx.otaRolloutMembership.findMany).not.toHaveBeenCalled();
  });

  it('membership con deployment existente → mismo updateId (no segundo create)', async () => {
    tx.$queryRaw
      .mockResolvedValueOnce([
        {
          status: OtaRolloutStatus.RUNNING,
          current_wave: 'W0',
          max_in_flight: 1,
          firmware_id: 'fw1',
        },
      ])
      .mockResolvedValueOnce([{ id: 'm1', device_id: 'd1' }]);
    tx.otaRolloutMembership.findMany.mockResolvedValue([]);
    tx.otaRolloutMembership.findUnique.mockResolvedValue({
      deploymentId: 'dep-1',
      claimId: 'c-old',
      deployment: {
        id: 'dep-1',
        updateId: 'upd-unique',
        status: 'PENDING',
        detail: null,
      },
    });

    const r = await service.claimNextMembershipAtomic('roll-1');
    expect(r).toMatchObject({
      kind: 'ready',
      deploymentId: 'dep-1',
      updateId: 'upd-unique',
    });
  });
});
