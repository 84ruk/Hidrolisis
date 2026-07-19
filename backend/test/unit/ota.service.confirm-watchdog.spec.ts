import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { DeviceStatus, OtaDeployStatus } from '@prisma/client';
import { OtaService } from '../../src/ota/ota.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import { OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL } from '../../src/ota/ota-remote-confirm.policy';

const mockPrisma = {
  otaDeployment: {
    findMany: jest.fn(),
    updateMany: jest.fn(),
  },
  device: {
    updateMany: jest.fn(),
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

describe('OtaService.expirePendingConfirmations (T025)', () => {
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

  afterEach(() => {
    service.onModuleDestroy();
  });

  it('marca TIMED_OUT sin incrementar failure ni afirmar rollback', async () => {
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
    mockPrisma.otaDeployment.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });

    const n = await service.expirePendingConfirmations(now);
    expect(n).toBe(1);

    expect(mockPrisma.otaDeployment.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'dep-1',
        status: OtaDeployStatus.PENDING_CONFIRMATION,
      },
      data: {
        status: OtaDeployStatus.TIMED_OUT,
        detail: OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL,
        completedAt: now,
      },
    });

    expect(mockPrisma.device.updateMany).toHaveBeenCalledWith({
      where: { deviceId: 'reactor-001', status: DeviceStatus.UPDATING },
      data: { status: DeviceStatus.OFFLINE },
    });

    // No hay update de otaFailureCount en este path
    expect(JSON.stringify(mockPrisma.device.updateMany.mock.calls)).not.toMatch(
      /otaFailureCount/,
    );
  });

  it('no expira dentro de la ventana de 15 min', async () => {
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

    const n = await service.expirePendingConfirmations(now);
    expect(n).toBe(0);
    expect(mockPrisma.otaDeployment.updateMany).not.toHaveBeenCalled();
  });
});
