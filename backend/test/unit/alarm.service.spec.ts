import { Test } from '@nestjs/testing';
import { AlarmService } from '../../src/reactor/services/alarm.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ReactorGateway } from '../../src/reactor/reactor.gateway';
import { AlarmPayload } from '../../src/mqtt/mqtt.types';

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockPrisma = {
  reactorAlarm: {
    create: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
  },
};

const mockGateway = {
  emitTelemetry: jest.fn(),
  emitAlarm: jest.fn(),
};

// ── Suite ───────────────────────────────────────────────────────────────────

describe('AlarmService', () => {
  let service: AlarmService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module = await Test.createTestingModule({
      providers: [
        AlarmService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ReactorGateway, useValue: mockGateway },
      ],
    }).compile();

    service = module.get(AlarmService);
  });

  // ── handleAlarm ────────────────────────────────────────────────────────────

  describe('handleAlarm', () => {
    it('persiste la alarma y emite por WebSocket', async () => {
      const alarm = {
        id: 'alarm-1',
        deviceId: 'reactor-001',
        lotId: null,
        type: 'TEMP_OVER_LIMIT',
        severity: 'CRITICAL',
        message: 'Temperatura excedida',
        resolvedAt: null,
        createdAt: new Date(),
      };
      mockPrisma.reactorAlarm.create.mockResolvedValue(alarm);

      const payload: AlarmPayload = {
        deviceId: 'reactor-001',
        type: 'TEMP_OVER_LIMIT' as any,
        severity: 'CRITICAL' as any,
        message: 'Temperatura excedida',
      };

      await service.handleAlarm(payload);

      expect(mockPrisma.reactorAlarm.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          deviceId: 'reactor-001',
          type: 'TEMP_OVER_LIMIT',
          severity: 'CRITICAL',
          message: 'Temperatura excedida',
          lotId: null,
        }),
      });
      expect(mockGateway.emitAlarm).toHaveBeenCalledWith(alarm);
    });

    it('usa type=GENERIC y severity=WARNING si no vienen en el payload', async () => {
      mockPrisma.reactorAlarm.create.mockResolvedValue({ id: 'a-2' });

      await service.handleAlarm({ deviceId: 'reactor-001', message: 'Error genérico' });

      expect(mockPrisma.reactorAlarm.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: 'GENERIC',
          severity: 'WARNING',
        }),
      });
    });

    it('incluye lotId si viene en el payload', async () => {
      mockPrisma.reactorAlarm.create.mockResolvedValue({ id: 'a-3' });

      await service.handleAlarm({
        deviceId: 'reactor-001',
        message: 'Error',
        lotId: 'lot-xyz',
      });

      expect(mockPrisma.reactorAlarm.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ lotId: 'lot-xyz' }),
      });
    });

    it('usa timestamp del payload si se provee', async () => {
      const ts = '2025-03-01T10:00:00.000Z';
      mockPrisma.reactorAlarm.create.mockResolvedValue({ id: 'a-4' });

      await service.handleAlarm({
        deviceId: 'reactor-001',
        message: 'Error con timestamp',
        timestamp: ts,
      });

      expect(mockPrisma.reactorAlarm.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ createdAt: new Date(ts) }),
      });
    });

    it('genera createdAt actual si el payload no trae timestamp', async () => {
      const before = Date.now();
      mockPrisma.reactorAlarm.create.mockResolvedValue({ id: 'a-5' });

      await service.handleAlarm({ deviceId: 'reactor-001', message: 'Sin timestamp' });

      const call = mockPrisma.reactorAlarm.create.mock.calls[0][0];
      const createdAt: Date = call.data.createdAt;
      expect(createdAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(createdAt.getTime()).toBeLessThanOrEqual(Date.now());
    });
  });

  // ── getActive ──────────────────────────────────────────────────────────────

  describe('getActive', () => {
    it('retorna solo alarmas sin resolvedAt', async () => {
      const alarms = [{ id: 'a-1', resolvedAt: null }];
      mockPrisma.reactorAlarm.findMany.mockResolvedValue(alarms);

      const result = await service.getActive();

      expect(mockPrisma.reactorAlarm.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { resolvedAt: null } }),
      );
      expect(result).toEqual(alarms);
    });

    it('filtra por deviceId si se provee', async () => {
      mockPrisma.reactorAlarm.findMany.mockResolvedValue([]);

      await service.getActive('reactor-001');

      expect(mockPrisma.reactorAlarm.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { resolvedAt: null, deviceId: 'reactor-001' },
        }),
      );
    });

    it('ordena por createdAt descendente', async () => {
      mockPrisma.reactorAlarm.findMany.mockResolvedValue([]);

      await service.getActive();

      expect(mockPrisma.reactorAlarm.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { createdAt: 'desc' } }),
      );
    });
  });

  // ── resolve ────────────────────────────────────────────────────────────────

  describe('resolve', () => {
    it('setea resolvedAt en la alarma indicada', async () => {
      const resolved = { id: 'alarm-1', resolvedAt: new Date() };
      mockPrisma.reactorAlarm.findUnique.mockResolvedValue({ id: 'alarm-1', resolvedAt: null });
      mockPrisma.reactorAlarm.update.mockResolvedValue(resolved);

      const result = await service.resolve('alarm-1');

      expect(mockPrisma.reactorAlarm.update).toHaveBeenCalledWith({
        where: { id: 'alarm-1' },
        data: { resolvedAt: expect.any(Date) },
      });
      expect(result.resolvedAt).toBeDefined();
    });
  });
});
