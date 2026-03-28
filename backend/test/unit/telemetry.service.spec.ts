import { Test } from '@nestjs/testing';
import { TelemetryService } from '../../src/reactor/services/telemetry.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ReactorGateway } from '../../src/reactor/reactor.gateway';
import { TelemetryPayload } from '../../src/mqtt/mqtt.types';

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockPrisma = {
  telemetryReading: {
    create: jest.fn(),
    findMany: jest.fn(),
  },
};

const mockGateway = {
  emitTelemetry: jest.fn(),
  emitAlarm: jest.fn(),
};

// ── Suite ───────────────────────────────────────────────────────────────────

describe('TelemetryService', () => {
  let service: TelemetryService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module = await Test.createTestingModule({
      providers: [
        TelemetryService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: ReactorGateway, useValue: mockGateway },
      ],
    }).compile();

    service = module.get(TelemetryService);
  });

  // ── handleTelemetry ────────────────────────────────────────────────────────

  describe('handleTelemetry', () => {
    it('persiste la lectura en BD y emite por WebSocket', async () => {
      const reading = {
        id: 'reading-1',
        deviceId: 'reactor-001',
        lotId: null,
        timestamp: new Date(),
        tempC: 55.2,
        pH: 4.8,
        heaterOn: true,
        pumpActive: false,
        reactorState: 'RUNNING',
      };
      mockPrisma.telemetryReading.create.mockResolvedValue(reading);

      const payload: TelemetryPayload = {
        deviceId: 'reactor-001',
        tempC: 55.2,
        pH: 4.8,
        heaterOn: true,
        pumpActive: false,
        state: 'RUNNING' as any,
      };

      await service.handleTelemetry(payload);

      expect(mockPrisma.telemetryReading.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          deviceId: 'reactor-001',
          tempC: 55.2,
          pH: 4.8,
          heaterOn: true,
          pumpActive: false,
          reactorState: 'RUNNING',
          lotId: null,
        }),
      });
      expect(mockGateway.emitTelemetry).toHaveBeenCalledWith(reading);
    });

    it('usa lotId del payload si viene incluido', async () => {
      const reading = { id: 'r-2', deviceId: 'reactor-001', lotId: 'lot-abc' };
      mockPrisma.telemetryReading.create.mockResolvedValue(reading);

      await service.handleTelemetry({
        deviceId: 'reactor-001',
        lotId: 'lot-abc',
        tempC: 50,
      });

      expect(mockPrisma.telemetryReading.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ lotId: 'lot-abc' }),
      });
    });

    it('usa timestamp del payload si se provee (ISO string)', async () => {
      const ts = '2025-01-15T12:00:00.000Z';
      mockPrisma.telemetryReading.create.mockResolvedValue({ id: 'r-3' });

      await service.handleTelemetry({ deviceId: 'reactor-001', timestamp: ts });

      expect(mockPrisma.telemetryReading.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ timestamp: new Date(ts) }),
      });
    });

    it('genera timestamp actual si el payload no trae uno', async () => {
      const before = Date.now();
      mockPrisma.telemetryReading.create.mockResolvedValue({ id: 'r-4' });

      await service.handleTelemetry({ deviceId: 'reactor-001', tempC: 55 });

      const call = mockPrisma.telemetryReading.create.mock.calls[0][0];
      const ts: Date = call.data.timestamp;
      expect(ts.getTime()).toBeGreaterThanOrEqual(before);
      expect(ts.getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('usa valores por defecto si vienen undefined (heaterOn=false, pumpActive=false, state=IDLE)', async () => {
      mockPrisma.telemetryReading.create.mockResolvedValue({ id: 'r-5' });

      await service.handleTelemetry({ deviceId: 'reactor-001' });

      expect(mockPrisma.telemetryReading.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          heaterOn: false,
          pumpActive: false,
          reactorState: 'IDLE',
        }),
      });
    });
  });

  // ── getLatest ──────────────────────────────────────────────────────────────

  describe('getLatest', () => {
    it('retorna lecturas filtradas por lotId', async () => {
      const readings = [{ id: 'r-1', lotId: 'lot-1' }];
      mockPrisma.telemetryReading.findMany.mockResolvedValue(readings);

      const result = await service.getLatest({ lotId: 'lot-1' });

      expect(mockPrisma.telemetryReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { lotId: 'lot-1' } }),
      );
      expect(result).toEqual(readings);
    });

    it('retorna lecturas filtradas por deviceId', async () => {
      mockPrisma.telemetryReading.findMany.mockResolvedValue([]);

      await service.getLatest({ deviceId: 'reactor-001' });

      expect(mockPrisma.telemetryReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { deviceId: 'reactor-001' } }),
      );
    });

    it('usa limit=100 por defecto', async () => {
      mockPrisma.telemetryReading.findMany.mockResolvedValue([]);

      await service.getLatest({});

      expect(mockPrisma.telemetryReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 100 }),
      );
    });

    it('usa el limit personalizado si se provee', async () => {
      mockPrisma.telemetryReading.findMany.mockResolvedValue([]);

      await service.getLatest({ limit: 10 });

      expect(mockPrisma.telemetryReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 10 }),
      );
    });

    it('ordena por timestamp descendente', async () => {
      mockPrisma.telemetryReading.findMany.mockResolvedValue([]);

      await service.getLatest({});

      expect(mockPrisma.telemetryReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { timestamp: 'desc' } }),
      );
    });
  });

  // ── getDeviceIds ───────────────────────────────────────────────────────────

  describe('getDeviceIds', () => {
    it('retorna lista de deviceIds únicos', async () => {
      mockPrisma.telemetryReading.findMany.mockResolvedValue([
        { deviceId: 'reactor-001' },
        { deviceId: 'reactor-002' },
      ]);

      const result = await service.getDeviceIds();

      expect(result).toEqual(['reactor-001', 'reactor-002']);
    });

    it('retorna lista vacía si no hay lecturas', async () => {
      mockPrisma.telemetryReading.findMany.mockResolvedValue([]);

      const result = await service.getDeviceIds();

      expect(result).toEqual([]);
    });
  });
});
