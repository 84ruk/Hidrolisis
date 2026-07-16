import { Test } from '@nestjs/testing';
import { AlarmService } from '../../src/reactor/services/alarm.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ReactorGateway } from '../../src/reactor/reactor.gateway';
import { AlarmPayload } from '../../src/mqtt/mqtt.types';

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockActor = { role: 'ADMIN', tenantId: 'tenant-a' } as never;

const mockPrisma = {
  reactorAlarm: {
    create: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
  },
  device: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
  },
  reactorLot: {
    findUnique: jest.fn(),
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
    mockPrisma.device.findUnique.mockResolvedValue({ tenantId: 'tenant-a' });
    mockPrisma.device.findMany.mockResolvedValue([]);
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
      expect(mockGateway.emitAlarm).toHaveBeenCalledWith(alarm, 'tenant-a');
    });

    it('emite con tenantId null si el device no existe', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);
      const alarm = { id: 'alarm-unknown', deviceId: 'reactor-999' };
      mockPrisma.reactorAlarm.create.mockResolvedValue(alarm);

      await service.handleAlarm({ deviceId: 'reactor-999', message: 'Error' });

      expect(mockGateway.emitAlarm).toHaveBeenCalledWith(alarm, null);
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

    it('aplica filtro tenant vía deviceId IN', async () => {
      mockPrisma.device.findMany.mockResolvedValue([{ deviceId: 'reactor-001' }]);
      mockPrisma.reactorAlarm.findMany.mockResolvedValue([]);

      await service.getActive(undefined, 'tenant-a');

      expect(mockPrisma.reactorAlarm.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { resolvedAt: null, deviceId: { in: ['reactor-001'] } },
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
      const resolved = { id: 'alarm-1', resolvedAt: new Date(), deviceId: 'reactor-001' };
      mockPrisma.reactorAlarm.findUnique.mockResolvedValue({
        id: 'alarm-1',
        resolvedAt: null,
        deviceId: 'reactor-001',
      });
      mockPrisma.reactorAlarm.update.mockResolvedValue(resolved);

      const result = await service.resolve('alarm-1', mockActor);

      expect(mockPrisma.reactorAlarm.update).toHaveBeenCalledWith({
        where: { id: 'alarm-1' },
        data: { resolvedAt: expect.any(Date) },
      });
      expect(result.resolvedAt).toBeDefined();
    });

    it('lanza NotFoundException si la alarma no existe', async () => {
      mockPrisma.reactorAlarm.findUnique.mockResolvedValue(null);

      await expect(service.resolve('no-existe', mockActor)).rejects.toThrow('not found');
      expect(mockPrisma.reactorAlarm.update).not.toHaveBeenCalled();
    });

    it('lanza BadRequestException si la alarma ya está resuelta', async () => {
      mockPrisma.reactorAlarm.findUnique.mockResolvedValue({
        id: 'alarm-1',
        resolvedAt: new Date('2025-01-01'),
        deviceId: 'reactor-001',
      });

      await expect(service.resolve('alarm-1', mockActor)).rejects.toThrow('already resolved');
      expect(mockPrisma.reactorAlarm.update).not.toHaveBeenCalled();
    });
  });

  // ── handleAlarm — gateway falla ────────────────────────────────────────────

  describe('handleAlarm — fallo de WebSocket', () => {
    it('persiste la alarma aunque el gateway falle al emitir', async () => {
      const alarm = { id: 'alarm-gw', deviceId: 'reactor-001', resolvedAt: null, createdAt: new Date() };
      mockPrisma.reactorAlarm.create.mockResolvedValue(alarm);
      mockGateway.emitAlarm.mockImplementation(() => { throw new Error('WS socket broken'); });

      await expect(
        service.handleAlarm({ deviceId: 'reactor-001', message: 'Error' }),
      ).resolves.not.toThrow();

      expect(mockPrisma.reactorAlarm.create).toHaveBeenCalledTimes(1);
    });
  });
});
