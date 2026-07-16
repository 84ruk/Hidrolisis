import { Test } from '@nestjs/testing';
import { TelemetryService } from '../../src/reactor/services/telemetry.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ReactorGateway } from '../../src/reactor/reactor.gateway';
import { TelemetryPayload } from '../../src/mqtt/mqtt.types';

// ── Mocks ───────────────────────────────────────────────────────────────────

const DEFAULT_DEVICE_CONFIG = {
  tempRangeMin: 0,
  tempRangeMax: 150,
  sensorPhMin: 0,
  sensorPhMax: 14,
};

const mockPrisma = {
  telemetryReading: {
    create: jest.fn(),
    findMany: jest.fn(),
  },
  deviceConfig: {
    findUnique: jest.fn(),
  },
  device: {
    findUnique: jest.fn(),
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

    // Por defecto: config válida con rangos estándar
    mockPrisma.deviceConfig.findUnique.mockResolvedValue(DEFAULT_DEVICE_CONFIG);
    mockPrisma.device.findUnique.mockResolvedValue({ tenantId: 'tenant-a' });
    mockPrisma.device.findMany.mockResolvedValue([]);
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
      expect(mockGateway.emitTelemetry).toHaveBeenCalledWith(reading, 'tenant-a');
    });

    it('emite con tenantId null si el device no existe', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);
      const reading = { id: 'reading-unknown', deviceId: 'reactor-999' };
      mockPrisma.telemetryReading.create.mockResolvedValue(reading);

      await service.handleTelemetry({ deviceId: 'reactor-999', tempC: 55 });

      expect(mockGateway.emitTelemetry).toHaveBeenCalledWith(reading, null);
    });

    it('emite con tenantId null si el device no tiene tenant asignado', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({ tenantId: null });
      const reading = { id: 'reading-unassigned', deviceId: 'reactor-001' };
      mockPrisma.telemetryReading.create.mockResolvedValue(reading);

      await service.handleTelemetry({ deviceId: 'reactor-001', tempC: 55 });

      expect(mockGateway.emitTelemetry).toHaveBeenCalledWith(reading, null);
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

    it('descarta la lectura si tempC supera tempRangeMax configurado en DeviceConfig', async () => {
      await service.handleTelemetry({ deviceId: 'reactor-001', tempC: 200 });

      expect(mockPrisma.telemetryReading.create).not.toHaveBeenCalled();
      expect(mockGateway.emitTelemetry).not.toHaveBeenCalled();
    });

    it('descarta la lectura si tempC está por debajo de tempRangeMin configurado', async () => {
      await service.handleTelemetry({ deviceId: 'reactor-001', tempC: -10 });

      expect(mockPrisma.telemetryReading.create).not.toHaveBeenCalled();
      expect(mockGateway.emitTelemetry).not.toHaveBeenCalled();
    });

    it('descarta la lectura si pH supera sensorPhMax configurado', async () => {
      await service.handleTelemetry({ deviceId: 'reactor-001', pH: 15 });

      expect(mockPrisma.telemetryReading.create).not.toHaveBeenCalled();
      expect(mockGateway.emitTelemetry).not.toHaveBeenCalled();
    });

    it('descarta la lectura si pH está por debajo de sensorPhMin configurado', async () => {
      await service.handleTelemetry({ deviceId: 'reactor-001', pH: -1 });

      expect(mockPrisma.telemetryReading.create).not.toHaveBeenCalled();
      expect(mockGateway.emitTelemetry).not.toHaveBeenCalled();
    });

    it('acepta lecturas en los límites exactos del rango configurado', async () => {
      mockPrisma.telemetryReading.create.mockResolvedValue({ id: 'r-boundary' });

      await service.handleTelemetry({ deviceId: 'reactor-001', tempC: 0, pH: 0 });
      await service.handleTelemetry({ deviceId: 'reactor-001', tempC: 150, pH: 14 });

      expect(mockPrisma.telemetryReading.create).toHaveBeenCalledTimes(2);
    });

    it('acepta lectura sin tempC ni pH (campos opcionales)', async () => {
      mockPrisma.telemetryReading.create.mockResolvedValue({ id: 'r-no-sensors' });

      await service.handleTelemetry({ deviceId: 'reactor-001', heaterOn: true });

      expect(mockPrisma.telemetryReading.create).toHaveBeenCalledTimes(1);
    });

    it('acepta la lectura si no existe DeviceConfig para el dispositivo', async () => {
      mockPrisma.deviceConfig.findUnique.mockResolvedValue(null);
      mockPrisma.telemetryReading.create.mockResolvedValue({ id: 'r-no-config' });

      await service.handleTelemetry({ deviceId: 'reactor-999', tempC: 999 });

      expect(mockPrisma.telemetryReading.create).toHaveBeenCalledTimes(1);
    });

    it('persiste la lectura aunque el gateway falle al emitir', async () => {
      mockPrisma.telemetryReading.create.mockResolvedValue({ id: 'r-ws-fail' });
      mockGateway.emitTelemetry.mockImplementation(() => { throw new Error('WS broken'); });

      await expect(
        service.handleTelemetry({ deviceId: 'reactor-001', tempC: 55 }),
      ).resolves.not.toThrow();

      expect(mockPrisma.telemetryReading.create).toHaveBeenCalledTimes(1);
    });
  });

  // ── getLatest ──────────────────────────────────────────────────────────────

  describe('getLatest', () => {
    it('retorna lecturas filtradas por lotId', async () => {
      const readings = [{ id: 'r-1', lotId: 'lot-1' }];
      mockPrisma.telemetryReading.findMany.mockResolvedValue(readings);

      const result = await service.getLatest({ lotId: 'lot-1' }, 'tenant-a');

      expect(mockPrisma.telemetryReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ lotId: 'lot-1' }),
        }),
      );
      expect(result).toEqual(readings);
    });

    it('aplica filtro tenant vía deviceId IN', async () => {
      mockPrisma.device.findMany.mockResolvedValue([{ deviceId: 'reactor-001' }]);
      mockPrisma.telemetryReading.findMany.mockResolvedValue([]);

      await service.getLatest({}, 'tenant-a');

      expect(mockPrisma.telemetryReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deviceId: { in: ['reactor-001'] } },
        }),
      );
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
    it('retorna lista de deviceIds únicos filtrados por tenant', async () => {
      mockPrisma.device.findMany.mockResolvedValue([{ deviceId: 'reactor-001' }]);
      mockPrisma.telemetryReading.findMany.mockResolvedValue([
        { deviceId: 'reactor-001' },
      ]);

      const result = await service.getDeviceIds('tenant-a');

      expect(result).toEqual(['reactor-001']);
      expect(mockPrisma.telemetryReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deviceId: { in: ['reactor-001'] } },
        }),
      );
    });

    it('SUPERADMIN retorna todos los deviceIds con telemetría', async () => {
      mockPrisma.telemetryReading.findMany.mockResolvedValue([
        { deviceId: 'reactor-001' },
        { deviceId: 'reactor-002' },
      ]);

      const result = await service.getDeviceIds(undefined);

      expect(result).toEqual(['reactor-001', 'reactor-002']);
      expect(mockPrisma.device.findMany).not.toHaveBeenCalled();
    });

    it('retorna lista vacía si no hay lecturas', async () => {
      mockPrisma.telemetryReading.findMany.mockResolvedValue([]);

      const result = await service.getDeviceIds();

      expect(result).toEqual([]);
    });
  });
});
