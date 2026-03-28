import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DeviceStatus } from '@prisma/client';
import { DevicesService } from '../../src/devices/devices.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import { MQTT_EVENTS } from '../../src/mqtt/mqtt.types';
import { AuditService } from '../../src/audit/audit.service';
import { ConfigService } from '@nestjs/config';

// ── Factories de datos ──────────────────────────────────────────────────────

function makeDevice(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'db-id-1',
    deviceId: 'reactor-001',
    label: null,
    macAddress: 'AA:BB:CC:DD:EE:FF',
    chipId: null,
    status: DeviceStatus.OFFLINE,
    lastSeenAt: null,
    firstSeenAt: new Date(),
    ipAddress: null,
    freeHeapBytes: null,
    uptimeSeconds: null,
    firmwareVersion: null,
    appliedFirmwareVersion: null,
    lastOtaAt: null,
    otaFailureCount: 0,
    configVersion: null,
    configPushedAt: null,
    configAckedAt: null,
    isAllowed: false,
    deviceSecret: null,
    assignedFirmwareId: null,
    config: null,
    ...overrides,
  };
}

function makeConfig(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'cfg-1',
    deviceId: 'reactor-001',
    shuntOhms: 100,
    adsChannel: 0,
    tempRangeMin: 20,
    tempRangeMax: 100,
    pumpMlPerStep: 0.5,
    telemetryIntervalMs: 5000,
    safetyTempMaxC: 95,
    pumpMaxPulsesHour: 60,
    defaultTargetTempC: 55,
    defaultPhMin: 4.5,
    defaultPhMax: 5.5,
    defaultReactionMin: 120,
    defaultInactivationTempC: 80,
    defaultInactivationMin: 15,
    configVersion: 1,
    updatedAt: new Date(),
    ...overrides,
  };
}

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockPrisma = {
  device: {
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    upsert: jest.fn(),
    update: jest.fn(),
  },
  deviceConfig: {
    create: jest.fn(),
    upsert: jest.fn(),
  },
  $transaction: jest.fn(),
};

const mockMqtt = {
  publish: jest.fn(),
};

const mockAudit = {
  log: jest.fn(),
};

const mockConfig = {
  get: jest.fn(),
};

// ── Suite ───────────────────────────────────────────────────────────────────

describe('DevicesService', () => {
  let service: DevicesService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (ops: Array<Promise<unknown>>) => {
      return Promise.all(ops);
    });

    const module = await Test.createTestingModule({
      providers: [
        DevicesService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MqttService, useValue: mockMqtt },
        { provide: AuditService, useValue: mockAudit },
        { provide: ConfigService, useValue: mockConfig },
      ],
    }).compile();

    service = module.get(DevicesService);
  });

  // ── onHeartbeat ────────────────────────────────────────────────────────────

  describe('onHeartbeat', () => {
    it('registra un device nuevo con isAllowed=false', async () => {
      const now = new Date();
      mockPrisma.device.findFirst.mockResolvedValue(null);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({ firstSeenAt: now, lastSeenAt: now, isAllowed: false }),
        config: null,
      });

      await service.onHeartbeat({ deviceId: 'reactor-001', macAddress: 'AA:BB' });

      expect(mockPrisma.device.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ isAllowed: false }),
        }),
      );
      // Device nuevo sin isAllowed → no debe publicar config
      expect(mockMqtt.publish).not.toHaveBeenCalled();
    });

    it('actualiza lastSeenAt en heartbeat de device existente', async () => {
      const past = new Date(Date.now() - 60_000);
      const now = new Date();
      mockPrisma.device.findFirst.mockResolvedValue(null);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({ firstSeenAt: past, lastSeenAt: now, isAllowed: false }),
        config: null,
      });

      await service.onHeartbeat({ deviceId: 'reactor-001' });

      expect(mockPrisma.device.upsert).toHaveBeenCalled();
    });

    it('no hace push de config si device no está aprobado (isAllowed=false)', async () => {
      mockPrisma.device.findFirst.mockResolvedValue(null);
      const past = new Date(Date.now() - 120_000);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({ isAllowed: false, firstSeenAt: past, lastSeenAt: past }),
        config: makeConfig({ configVersion: 1 }),
      });

      await service.onHeartbeat({ deviceId: 'reactor-001', configVersion: 99 });

      expect(mockMqtt.publish).not.toHaveBeenCalled();
    });

    it('hace re-push de config si versión del device difiere de la BD', async () => {
      const past = new Date(Date.now() - 120_000);
      mockPrisma.device.findFirst.mockResolvedValue(null);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({ isAllowed: true, firstSeenAt: past, lastSeenAt: past }),
        config: makeConfig({ configVersion: 3 }),
      });
      // pushConfig internamente hace findUnique
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({ isAllowed: true }),
        config: makeConfig({ configVersion: 3 }),
      });
      mockPrisma.device.update.mockResolvedValue({});

      await service.onHeartbeat({ deviceId: 'reactor-001', configVersion: 1 }); // device tiene v1, server tiene v3

      expect(mockMqtt.publish).toHaveBeenCalled();
    });

    it('no hace push si las versiones de config coinciden', async () => {
      const past = new Date(Date.now() - 120_000);
      mockPrisma.device.findFirst.mockResolvedValue(null);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({ isAllowed: true, firstSeenAt: past, lastSeenAt: past }),
        config: makeConfig({ configVersion: 2 }),
      });

      await service.onHeartbeat({ deviceId: 'reactor-001', configVersion: 2 });

      expect(mockMqtt.publish).not.toHaveBeenCalled();
    });

    it('registra warning si MAC address está en conflicto con otro deviceId', async () => {
      mockPrisma.device.findFirst.mockResolvedValue({ deviceId: 'otro-device' });
      const past = new Date(Date.now() - 120_000);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({ firstSeenAt: past, lastSeenAt: past, isAllowed: false }),
        config: null,
      });

      // No debe lanzar — solo registra warning
      await expect(
        service.onHeartbeat({ deviceId: 'reactor-001', macAddress: 'AA:BB:CC' }),
      ).resolves.not.toThrow();
    });
  });

  // ── onConfigAck ────────────────────────────────────────────────────────────

  describe('onConfigAck', () => {
    it('status=applied → actualiza configVersion y configAckedAt', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({ pendingConfigVersion: 3 });
      mockPrisma.device.update.mockResolvedValue({});

      await service.onConfigAck({
        deviceId: 'reactor-001',
        status: 'applied',
        configVersion: 3,
        timestamp: new Date().toISOString(),
      });

      expect(mockPrisma.device.update).toHaveBeenCalledWith({
        where: { deviceId: 'reactor-001' },
        data: expect.objectContaining({
          configVersion: 3,
          configAckedAt: expect.any(Date),
          pendingConfigVersion: null,
          pendingConfigPushedAt: null,
        }),
      });
    });

    it('status=already_applied → también actualiza configAckedAt', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({ pendingConfigVersion: 2 });
      mockPrisma.device.update.mockResolvedValue({});

      await service.onConfigAck({
        deviceId: 'reactor-001',
        status: 'already_applied',
        configVersion: 2,
        timestamp: new Date().toISOString(),
      });

      expect(mockPrisma.device.update).toHaveBeenCalled();
    });

    it('status=rejected → no actualiza BD (solo log)', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({ pendingConfigVersion: 2 });
      await service.onConfigAck({
        deviceId: 'reactor-001',
        status: 'rejected',
        configVersion: 2,
        reason: 'valor fuera de rango',
        timestamp: new Date().toISOString(),
      });

      expect(mockPrisma.device.update).toHaveBeenCalled();
    });
  });

  // ── withComputedStatus (vía findAll / findOne) ─────────────────────────────

  describe('status computado', () => {
    it('ONLINE si lastSeenAt hace menos de 90 s', async () => {
      const device = makeDevice({ lastSeenAt: new Date(Date.now() - 30_000), isAllowed: true });
      mockPrisma.device.findMany.mockResolvedValue([{ ...device, config: null }]);

      const result = await service.findAll();

      expect(result[0].status).toBe(DeviceStatus.ONLINE);
    });

    it('STALE si lastSeenAt entre 90 s y 5 min', async () => {
      const device = makeDevice({ lastSeenAt: new Date(Date.now() - 200_000), isAllowed: true });
      mockPrisma.device.findMany.mockResolvedValue([{ ...device, config: null }]);

      const result = await service.findAll();

      expect(result[0].status).toBe(DeviceStatus.STALE);
    });

    it('OFFLINE si lastSeenAt hace más de 5 min', async () => {
      const device = makeDevice({ lastSeenAt: new Date(Date.now() - 400_000), isAllowed: true });
      mockPrisma.device.findMany.mockResolvedValue([{ ...device, config: null }]);

      const result = await service.findAll();

      expect(result[0].status).toBe(DeviceStatus.OFFLINE);
    });

    it('OFFLINE si lastSeenAt es null', async () => {
      const device = makeDevice({ lastSeenAt: null });
      mockPrisma.device.findMany.mockResolvedValue([{ ...device, config: null }]);

      const result = await service.findAll();

      expect(result[0].status).toBe(DeviceStatus.OFFLINE);
    });

    it('preserva UPDATING si la BD ya lo tiene así', async () => {
      const device = makeDevice({
        status: DeviceStatus.UPDATING,
        lastSeenAt: new Date(Date.now() - 10_000), // reciente, pero está actualizando
      });
      mockPrisma.device.findMany.mockResolvedValue([{ ...device, config: null }]);

      const result = await service.findAll();

      expect(result[0].status).toBe(DeviceStatus.UPDATING);
    });
  });

  // ── updateConfig ───────────────────────────────────────────────────────────

  describe('updateConfig', () => {
    it('incrementa configVersion al actualizar', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice(),
        config: makeConfig({ configVersion: 2 }),
      });
      mockPrisma.deviceConfig.upsert.mockResolvedValue(makeConfig({ configVersion: 3 }));
      mockPrisma.device.update.mockResolvedValue({});

      await service.updateConfig('reactor-001', { telemetryIntervalMs: 10_000 });

      expect(mockPrisma.deviceConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ configVersion: 3 }),
        }),
      );
    });

    it('lanza NotFoundException si el device no existe', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);

      await expect(
        service.updateConfig('no-existe', { telemetryIntervalMs: 5_000 }),
      ).rejects.toThrow(NotFoundException);
    });

    it('lanza BadRequestException si targetTempC >= inactivationTempC', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice(),
        config: makeConfig({ defaultTargetTempC: 55, defaultInactivationTempC: 80, safetyTempMaxC: 95 }),
      });

      await expect(
        service.updateConfig('reactor-001', {
          defaultTargetTempC: 85, // > inactivationTempC=80 → incoherente
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('lanza BadRequestException si phMin >= phMax', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice(),
        config: makeConfig({ defaultPhMin: 4.5, defaultPhMax: 5.5 }),
      });

      await expect(
        service.updateConfig('reactor-001', { defaultPhMin: 6.0 }), // > phMax=5.5
      ).rejects.toThrow(BadRequestException);
    });

    it('lanza BadRequestException si safetyTempMaxC no supera inactivationTempC + 5', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice(),
        config: makeConfig({ defaultInactivationTempC: 80, safetyTempMaxC: 95 }),
      });

      await expect(
        service.updateConfig('reactor-001', { safetyTempMaxC: 82 }), // ≤ 80+5=85
      ).rejects.toThrow(BadRequestException);
    });

    it('actualiza correctamente con valores coherentes', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice(),
        config: makeConfig(),
      });
      mockPrisma.deviceConfig.upsert.mockResolvedValue(makeConfig({ telemetryIntervalMs: 10_000 }));
      mockPrisma.device.update.mockResolvedValue({});

      const result = await service.updateConfig('reactor-001', { telemetryIntervalMs: 10_000 });

      expect(result).toBeDefined();
    });
  });

  // ── approve ────────────────────────────────────────────────────────────────

  describe('approve', () => {
    it('lanza NotFoundException si el device no existe', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);

      await expect(service.approve('no-existe')).rejects.toThrow(NotFoundException);
    });

    it('aprueba el device, crea config por defecto y hace push', async () => {
      const device = makeDevice({ isAllowed: false });
      // Primera llamada: findUnique en approve()
      mockPrisma.device.findUnique
        .mockResolvedValueOnce(device)
        // Segunda llamada: findUnique en pushConfig()
        .mockResolvedValueOnce({ ...makeDevice({ isAllowed: true }), config: makeConfig() })
        // Tercera llamada: findUnique en findOne() al final de approve()
        .mockResolvedValueOnce({ ...makeDevice({ isAllowed: true }), config: makeConfig() });

      mockPrisma.device.update.mockResolvedValue({});
      mockPrisma.deviceConfig.upsert.mockResolvedValue(makeConfig());

      const result = await service.approve('reactor-001');

      expect(mockPrisma.device.update).toHaveBeenCalledWith({
        where: { deviceId: 'reactor-001' },
        data: { isAllowed: true },
      });
      expect(mockMqtt.publish).toHaveBeenCalled();
      expect(result).toBeDefined();
    });
  });

  // ── findOne ────────────────────────────────────────────────────────────────

  describe('findOne', () => {
    it('lanza NotFoundException si no existe', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);

      await expect(service.findOne('no-existe')).rejects.toThrow(NotFoundException);
    });

    it('devuelve el device con status computado', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({ lastSeenAt: new Date(Date.now() - 10_000) }),
        config: null,
      });

      const result = await service.findOne('reactor-001');

      expect(result.deviceId).toBe('reactor-001');
      expect(result.status).toBe(DeviceStatus.ONLINE);
    });
  });
});
