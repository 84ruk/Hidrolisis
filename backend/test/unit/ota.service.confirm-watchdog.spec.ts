import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { OtaDeployStatus } from '@prisma/client';
import { OtaService } from '../../src/ota/ota.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';

const mockPrisma = {
  otaDeployment: {
    findMany: jest.fn(),
  },
};

const mockMqtt = {};
const mockConfig = {
  get: jest.fn((key: string) => {
    if (key === 'ota.baseUrl') return 'http://localhost:3001';
    if (key === 'ota.tokenExpiryMinutes') return 60;
    if (key === 'ota.remoteConfirmTimeoutMinutes') return 15;
    if (key === 'ota.confirmWatchdogIntervalMs') return 60_000;
    if (key === 'ota.storagePath') return '/tmp/ota-test';
    return undefined;
  }),
};

describe('OtaService.findExpiredPendingConfirmations (T025/T047)', () => {
  let service: OtaService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        OtaService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MqttService, useValue: mockMqtt },
        { provide: ConfigService, useValue: mockConfig },
      ],
    }).compile();

    service = module.get(OtaService);
  });

  it('lista candidatos vencidos sin mutar', async () => {
    const now = new Date('2026-07-19T12:30:00.000Z');
    const pendingSince = new Date('2026-07-19T12:00:00.000Z'); // 30 min

    mockPrisma.otaDeployment.findMany.mockResolvedValue([
      {
        id: 'dep-1',
        updateId: 'upd-1',
        deviceId: 'reactor-001',
        pendingConfirmationAt: pendingSince,
      },
    ]);

    const rows = await service.findExpiredPendingConfirmations(now);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('dep-1');
    expect(mockPrisma.otaDeployment.findMany).toHaveBeenCalledWith({
      where: { status: OtaDeployStatus.PENDING_CONFIRMATION },
      select: {
        id: true,
        updateId: true,
        deviceId: true,
        pendingConfirmationAt: true,
      },
    });
  });

  it('no lista dentro de la ventana de 15 min', async () => {
    const now = new Date('2026-07-19T12:10:00.000Z');
    const pendingSince = new Date('2026-07-19T12:00:00.000Z'); // 10 min

    mockPrisma.otaDeployment.findMany.mockResolvedValue([
      {
        id: 'dep-2',
        updateId: 'upd-2',
        deviceId: 'reactor-002',
        pendingConfirmationAt: pendingSince,
      },
    ]);

    const rows = await service.findExpiredPendingConfirmations(now);
    expect(rows).toHaveLength(0);
  });
});
