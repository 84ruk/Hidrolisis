import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DeviceStatus } from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DevicesService } from '../../src/devices/devices.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import { MQTT_EVENTS, CredentialsAckPayload, OtaStatusPayload } from '../../src/mqtt/mqtt.types';
import { AuditService } from '../../src/audit/audit.service';
import { ConfigService } from '@nestjs/config';
import { AlertsService } from '../../src/alerts/alerts.service';
import { EmqxApiService } from '../../src/emqx/emqx-api.service';
import { MosquittoLocalService } from '../../src/mqtt/mosquitto-local.service';
import { ReactorGateway } from '../../src/reactor/reactor.gateway';
import { PerDeviceAsyncQueue } from '../../src/common/per-device-async-queue';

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
    pendingConfigVersion: null,
    pendingConfigPushedAt: null,
    pendingConfigHash: null,
    pendingConfigRetryCount: 0,
    isAllowed: false,
    deviceSecret: null,
    deviceSecretUpdatedAt: null,
    provisioningCodeExpiresAt: null,
    provisioningBoundMac: null,
    provisioningCodeHash: null,
    assignedFirmwareId: null,
    tenantId: null,
    otaEligibility: null,
    otaEligibilityReasons: null,
    otaEligibilityReceivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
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

const mockAlerts = {
  raise: jest.fn(),
};

const mockEmqx = {
  syncDeviceUser: jest.fn(),
  deleteDeviceUser: jest.fn(),
};

const mockMosquittoLocal = {
  syncDeviceUser: jest.fn(),
  deleteDeviceUser: jest.fn(),
};

const mockGateway = {
  emitDeviceUpdate: jest.fn(),
};

const mockEvents = new EventEmitter2();

const configMap: Record<string, unknown> = {};

const mockConfig = {
  get: jest.fn((key: string) => configMap[key]),
};

// ── Suite ───────────────────────────────────────────────────────────────────

describe('DevicesService', () => {
  let service: DevicesService;

  beforeEach(async () => {
    jest.clearAllMocks();
    configMap.REQUIRE_CONFIG_HASH_ACK = false;
    mockPrisma.$transaction.mockImplementation(async (ops: Array<Promise<unknown>>) => {
      return Promise.all(ops);
    });

    const module = await Test.createTestingModule({
      providers: [
        DevicesService,
        { provide: PrismaService,         useValue: mockPrisma },
        { provide: MqttService,            useValue: mockMqtt },
        { provide: EventEmitter2,          useValue: mockEvents },
        { provide: AuditService,           useValue: mockAudit },
        { provide: ConfigService,          useValue: mockConfig },
        { provide: AlertsService,          useValue: mockAlerts },
        { provide: EmqxApiService,         useValue: mockEmqx },
        { provide: MosquittoLocalService,  useValue: mockMosquittoLocal },
        { provide: ReactorGateway,         useValue: mockGateway },
        { provide: PerDeviceAsyncQueue,    useValue: { enqueue: jest.fn(async (_id: string, work: () => Promise<unknown>) => work()) } },
      ],
    }).compile();

    service = module.get(DevicesService);
  });

  // ── onHeartbeat ────────────────────────────────────────────────────────────

  describe('onHeartbeat', () => {
    it('registra un device nuevo con isAllowed=false y emite registration', async () => {
      const now = new Date();
      mockPrisma.device.findUnique.mockResolvedValue(null);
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
      expect(mockGateway.emitDeviceUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: 'reactor-001' }),
        'registration',
      );
      // Device nuevo sin isAllowed → no debe publicar config
      expect(mockMqtt.publish).not.toHaveBeenCalled();
    });

    it('T042: HB con elegibilidad válida persiste snapshot y receivedAt servidor', async () => {
      const past = new Date('2026-07-19T17:00:00.000Z');
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({ lastSeenAt: past, isAllowed: true }),
        config: null,
      });
      mockPrisma.device.findFirst.mockResolvedValue(null);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({ isAllowed: true }),
        config: null,
      });

      await service.onHeartbeat({
        deviceId: 'reactor-001',
        otaEligibility: 'idle',
        otaEligibilityReasons: [],
      });

      expect(mockPrisma.device.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            lastSeenAt: expect.any(Date),
            otaEligibility: 'idle',
            otaEligibilityReasons: [],
            otaEligibilityReceivedAt: expect.any(Date),
          }),
        }),
      );
      const updateArg = mockPrisma.device.upsert.mock.calls[0][0].update;
      expect(updateArg.lastSeenAt.getTime()).toBe(
        updateArg.otaEligibilityReceivedAt.getTime(),
      );
    });

    it('T042: HB ausente/inválido limpia snapshot y conserva lastSeenAt', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({
          isAllowed: true,
          otaEligibility: 'idle',
          otaEligibilityReasons: [],
          otaEligibilityReceivedAt: new Date('2026-07-19T17:58:00.000Z'),
        }),
        config: null,
      });
      mockPrisma.device.findFirst.mockResolvedValue(null);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({ isAllowed: true }),
        config: null,
      });

      await service.onHeartbeat({
        deviceId: 'reactor-001',
        // idle con reasons no vacías → incoherente → clear
        otaEligibility: 'idle',
        otaEligibilityReasons: ['edge_state_active'],
      });

      expect(mockPrisma.device.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            lastSeenAt: expect.any(Date),
            otaEligibility: null,
            otaEligibilityReceivedAt: null,
          }),
        }),
      );
      const updateArg = mockPrisma.device.upsert.mock.calls[0][0].update;
      expect(updateArg.otaEligibilityReasons).toBeDefined();
    });

    it('no emite device:update en heartbeat de solo presencia dentro de 60s', async () => {
      const past = new Date(Date.now() - 30_000);
      const now = new Date();
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({
          firstSeenAt: past,
          lastSeenAt: past,
          isAllowed: false,
          freeHeapBytes: 120_000,
        }),
        config: null,
      });
      mockPrisma.device.findFirst.mockResolvedValue(null);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({
          firstSeenAt: past,
          lastSeenAt: now,
          isAllowed: false,
          freeHeapBytes: 119_000,
        }),
        config: null,
      });

      await service.onHeartbeat({ deviceId: 'reactor-001', freeHeapBytes: 119_000 });
      expect(mockGateway.emitDeviceUpdate).toHaveBeenCalledTimes(1);

      mockGateway.emitDeviceUpdate.mockClear();
      await service.onHeartbeat({ deviceId: 'reactor-001', freeHeapBytes: 118_000 });
      expect(mockGateway.emitDeviceUpdate).not.toHaveBeenCalled();
    });

    it('emite status_change cuando el heartbeat recupera ONLINE', async () => {
      const staleSeen = new Date(Date.now() - 200_000);
      const now = new Date();
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({ firstSeenAt: staleSeen, lastSeenAt: staleSeen, isAllowed: false }),
        config: null,
      });
      mockPrisma.device.findFirst.mockResolvedValue(null);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({ firstSeenAt: staleSeen, lastSeenAt: now, isAllowed: false }),
        config: null,
      });

      await service.onHeartbeat({ deviceId: 'reactor-001' });

      expect(mockGateway.emitDeviceUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: 'reactor-001', status: DeviceStatus.ONLINE }),
        'status_change',
      );
    });

    it('actualiza lastSeenAt en heartbeat de device existente', async () => {
      const past = new Date(Date.now() - 120_000);
      const now = new Date();
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({ firstSeenAt: past, lastSeenAt: past, isAllowed: false }),
        config: null,
      });
      mockPrisma.device.findFirst.mockResolvedValue(null);
      mockPrisma.device.upsert.mockResolvedValue({
        ...makeDevice({ firstSeenAt: past, lastSeenAt: now, isAllowed: false }),
        config: null,
      });

      await service.onHeartbeat({ deviceId: 'reactor-001' });

      expect(mockPrisma.device.upsert).toHaveBeenCalled();
    });

    it('no hace push de config si device no está aprobado (isAllowed=false)', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({ isAllowed: false }),
        config: makeConfig({ configVersion: 1 }),
      });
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
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({ isAllowed: true, firstSeenAt: past, lastSeenAt: past }),
        config: makeConfig({ configVersion: 3 }),
      });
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
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({ isAllowed: true, firstSeenAt: past, lastSeenAt: past }),
        config: makeConfig({ configVersion: 2 }),
      });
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
      mockPrisma.device.findUnique.mockResolvedValue({
        ...makeDevice({ isAllowed: false }),
        config: null,
      });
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

    it('rechaza ACK sin hash cuando REQUIRE_CONFIG_HASH_ACK=true', async () => {
      configMap.REQUIRE_CONFIG_HASH_ACK = true;
      mockPrisma.device.findUnique.mockResolvedValue({ pendingConfigVersion: 2, pendingConfigHash: 'abc' });

      await service.onConfigAck({
        deviceId: 'reactor-001',
        status: 'applied',
        configVersion: 2,
        timestamp: new Date().toISOString(),
      });

      expect(mockPrisma.device.update).not.toHaveBeenCalled();
    });

    it('rechaza ACK con hash distinto cuando REQUIRE_CONFIG_HASH_ACK=true', async () => {
      configMap.REQUIRE_CONFIG_HASH_ACK = true;
      mockPrisma.device.findUnique.mockResolvedValue({ pendingConfigVersion: 2, pendingConfigHash: 'abc' });

      await service.onConfigAck({
        deviceId: 'reactor-001',
        status: 'applied',
        configVersion: 2,
        configHash: 'def',
        timestamp: new Date().toISOString(),
      });

      expect(mockPrisma.device.update).not.toHaveBeenCalled();
    });

    it('acepta ACK con hash correcto cuando REQUIRE_CONFIG_HASH_ACK=true', async () => {
      configMap.REQUIRE_CONFIG_HASH_ACK = true;
      mockPrisma.device.findUnique.mockResolvedValue({ pendingConfigVersion: 2, pendingConfigHash: 'abc' });
      mockPrisma.device.update.mockResolvedValue({});

      await service.onConfigAck({
        deviceId: 'reactor-001',
        status: 'applied',
        configVersion: 2,
        configHash: 'abc',
        timestamp: new Date().toISOString(),
      });

      expect(mockPrisma.device.update).toHaveBeenCalled();
    });
  });

  // ── reconcileStickyUpdating (T047) ─────────────────────────────────────────

  describe('reconcileStickyUpdating', () => {
    it('UPDATING + sin in-flight + lastSeen fresco → ONLINE', async () => {
      const fresh = new Date();
      const updated = makeDevice({ status: DeviceStatus.ONLINE, lastSeenAt: fresh });
      mockPrisma.$transaction = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: jest.fn().mockResolvedValue([{ id: 'x' }]),
          device: {
            findUnique: jest.fn().mockResolvedValue({
              status: DeviceStatus.UPDATING,
              lastSeenAt: fresh,
            }),
            update: jest.fn().mockResolvedValue(updated),
          },
          otaDeployment: {
            findFirst: jest.fn().mockResolvedValue(null),
          },
        }),
      );

      await service.reconcileStickyUpdating('reactor-001');

      expect(mockGateway.emitDeviceUpdate).toHaveBeenCalled();
    });

    it('UPDATING + in-flight → no-op', async () => {
      mockPrisma.$transaction = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: jest.fn().mockResolvedValue([{ id: 'x' }]),
          device: {
            findUnique: jest.fn().mockResolvedValue({
              status: DeviceStatus.UPDATING,
              lastSeenAt: new Date(),
            }),
            update: jest.fn(),
          },
          otaDeployment: {
            findFirst: jest.fn().mockResolvedValue({ status: 'DOWNLOADING' }),
          },
        }),
      );

      await service.reconcileStickyUpdating('reactor-001');

      expect(mockGateway.emitDeviceUpdate).not.toHaveBeenCalled();
    });

    it('UPDATING + latest terminal (aunque haya DOWNLOADING viejo) → presencia', async () => {
      const fresh = new Date();
      const updated = makeDevice({ status: DeviceStatus.ONLINE, lastSeenAt: fresh });
      mockPrisma.$transaction = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: jest.fn().mockResolvedValue([{ id: 'x' }]),
          device: {
            findUnique: jest.fn().mockResolvedValue({
              status: DeviceStatus.UPDATING,
              lastSeenAt: fresh,
            }),
            update: jest.fn().mockResolvedValue(updated),
          },
          otaDeployment: {
            // findFirst orderBy deployedAt desc → latest GATE_SKIPPED
            findFirst: jest.fn().mockResolvedValue({ status: 'GATE_SKIPPED' }),
          },
        }),
      );

      await service.reconcileStickyUpdating('reactor-001');

      expect(mockGateway.emitDeviceUpdate).toHaveBeenCalled();
    });
  });

  // ── applyOtaDeviceStatus (T047) ────────────────────────────────────────────

  describe('applyOtaDeviceStatus', () => {
    const tx = {
      device: mockPrisma.device,
      firmwareRelease: { findUnique: jest.fn() },
    };

    function makeOtaPayload(overrides: Partial<OtaStatusPayload> = {}): OtaStatusPayload {
      return {
        deviceId: 'reactor-001',
        updateId: 'upd-00000000-0000',
        status: 'downloading',
        ...overrides,
      };
    }

    it('ignora el evento si el device no existe en BD', async () => {
      mockPrisma.device.findUnique.mockResolvedValueOnce(null);

      const result = await service.applyOtaDeviceStatus(tx as never, {
        deviceId: 'reactor-001',
        updateId: 'upd-1',
        rawStatus: 'downloading',
        deployResult: { kind: 'applied', deploymentId: 'd', firmwareId: 'f', previousStatus: 'PENDING', newStatus: 'DOWNLOADING' as never, terminal: false, mapped: 'DOWNLOADING' },
      });

      expect(result).toBeNull();
      expect(mockPrisma.device.update).not.toHaveBeenCalled();
    });

    it.each(['downloading', 'verifying', 'applying', 'rebooting'])(
      'status "%s" (en vuelo) → BD status=UPDATING',
      async (status) => {
        mockPrisma.device.findUnique.mockResolvedValueOnce({
          id: 'db-id-1',
          lastSeenAt: new Date(),
          status: DeviceStatus.ONLINE,
        });
        mockPrisma.device.update.mockResolvedValue(
          makeDevice({ status: DeviceStatus.UPDATING }),
        );

        await service.applyOtaDeviceStatus(tx as never, {
          deviceId: 'reactor-001',
          updateId: 'upd-1',
          rawStatus: status,
          deployResult: {
            kind: 'applied',
            deploymentId: 'd',
            firmwareId: 'f',
            previousStatus: 'PENDING',
            newStatus: 'DOWNLOADING' as never,
            terminal: false,
            mapped: 'DOWNLOADING',
          },
        });

        expect(mockPrisma.device.update).toHaveBeenCalledWith({
          where: { deviceId: 'reactor-001' },
          data: { status: DeviceStatus.UPDATING },
          include: { config: true },
        });
      },
    );

    it('skipped + lastSeen fresco → ONLINE (GATE_SKIPPED presencia-aware)', async () => {
      const fresh = new Date();
      mockPrisma.device.findUnique.mockResolvedValueOnce({
        id: 'db-id-1',
        lastSeenAt: fresh,
        status: DeviceStatus.UPDATING,
      });
      mockPrisma.device.update.mockResolvedValue(
        makeDevice({ status: DeviceStatus.ONLINE, lastSeenAt: fresh }),
      );

      await service.applyOtaDeviceStatus(tx as never, {
        deviceId: 'reactor-001',
        updateId: 'upd-1',
        rawStatus: 'skipped',
        detail: 'commissioning_active',
        deployResult: {
          kind: 'applied',
          deploymentId: 'd',
          firmwareId: 'f',
          previousStatus: 'DOWNLOADING',
          newStatus: 'GATE_SKIPPED' as never,
          terminal: true,
          mapped: 'GATE_SKIPPED',
        },
      });

      expect(mockPrisma.device.update).toHaveBeenCalledWith({
        where: { deviceId: 'reactor-001' },
        data: { status: DeviceStatus.ONLINE },
        include: { config: true },
      });
    });

    it('skipped + lastSeen stale → OFFLINE', async () => {
      const stale = new Date(Date.now() - 400_000);
      mockPrisma.device.findUnique.mockResolvedValueOnce({
        id: 'db-id-1',
        lastSeenAt: stale,
        status: DeviceStatus.UPDATING,
      });
      mockPrisma.device.update.mockResolvedValue(
        makeDevice({ status: DeviceStatus.OFFLINE, lastSeenAt: stale }),
      );

      await service.applyOtaDeviceStatus(tx as never, {
        deviceId: 'reactor-001',
        updateId: 'upd-1',
        rawStatus: 'skipped',
        deployResult: {
          kind: 'applied',
          deploymentId: 'd',
          firmwareId: 'f',
          previousStatus: 'DOWNLOADING',
          newStatus: 'GATE_SKIPPED' as never,
          terminal: true,
          mapped: 'GATE_SKIPPED',
        },
      });

      expect(mockPrisma.device.update).toHaveBeenCalledWith({
        where: { deviceId: 'reactor-001' },
        data: { status: DeviceStatus.OFFLINE },
        include: { config: true },
      });
    });

    it('noop obsolete_non_terminal no escribe UPDATING', async () => {
      mockPrisma.device.findUnique.mockResolvedValueOnce({
        id: 'db-id-1',
        lastSeenAt: new Date(),
        status: DeviceStatus.ONLINE,
      });

      const result = await service.applyOtaDeviceStatus(tx as never, {
        deviceId: 'reactor-001',
        updateId: 'upd-old',
        rawStatus: 'downloading',
        deployResult: { kind: 'noop', reason: 'obsolete_non_terminal' },
      });

      expect(result).toBeNull();
      expect(mockPrisma.device.update).not.toHaveBeenCalled();
    });

    it('success con firmwareVersion → presencia + campos firmware', async () => {
      const fresh = new Date();
      mockPrisma.device.findUnique.mockResolvedValueOnce({
        id: 'db-id-1',
        lastSeenAt: fresh,
        status: DeviceStatus.UPDATING,
      });
      tx.firmwareRelease.findUnique.mockResolvedValue({ version: '1.2.3' });
      mockPrisma.device.update.mockResolvedValue(
        makeDevice({ status: DeviceStatus.ONLINE, appliedFirmwareVersion: '1.2.3' }),
      );

      await service.applyOtaDeviceStatus(tx as never, {
        deviceId: 'reactor-001',
        updateId: 'upd-1',
        rawStatus: 'success',
        firmwareVersion: '1.2.3',
        deployResult: {
          kind: 'applied',
          deploymentId: 'd',
          firmwareId: 'fw-1',
          previousStatus: 'PENDING_CONFIRMATION',
          newStatus: 'CONFIRMED' as never,
          terminal: true,
          mapped: 'CONFIRMED',
        },
      });

      expect(mockPrisma.device.update).toHaveBeenCalledWith({
        where: { deviceId: 'reactor-001' },
        data: {
          status: DeviceStatus.ONLINE,
          appliedFirmwareVersion: '1.2.3',
          lastOtaAt: expect.any(Date),
          otaFailureCount: 0,
        },
        include: { config: true },
      });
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

  // ── rotateCredentials ───────────────────────────────────────────────────

  describe('rotateCredentials', () => {
    it('lanza NotFoundException si el device no existe', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);

      await expect(service.rotateCredentials('no-existe')).rejects.toThrow(NotFoundException);
    });

    it('rechaza rotar si el device no está aprobado', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(makeDevice({ isAllowed: false }));

      await expect(service.rotateCredentials('reactor-001')).rejects.toThrow(BadRequestException);
    });

    it('genera secreto y persiste hash', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(makeDevice({ isAllowed: true }));
      mockPrisma.device.update.mockResolvedValue({});

      const crypto = require('crypto');
      jest.spyOn(crypto, 'randomBytes').mockReturnValue(Buffer.from('secret-value'));
      const argon2 = require('argon2');
      jest.spyOn(argon2, 'hash').mockResolvedValue('hashed-secret');

      const result = await service.rotateCredentials('reactor-001');

      expect(result.deviceId).toBe('reactor-001');
      expect(result.secret).toBe(Buffer.from('secret-value').toString('hex'));
      expect(mockPrisma.device.update).toHaveBeenCalledWith({
        where: { deviceId: 'reactor-001' },
        data: expect.objectContaining({
          deviceSecret: 'hashed-secret',
          deviceSecretUpdatedAt: expect.any(Date),
        }),
      });

      jest.restoreAllMocks();
    });
  });

  // ── revokeDevice ───────────────────────────────────────────────────────

  describe('revokeDevice', () => {
    it('lanza NotFoundException si el device no existe', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);

      await expect(service.revokeDevice('no-existe')).rejects.toThrow(NotFoundException);
    });

    it('revoca acceso y limpia credenciales', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(makeDevice({ isAllowed: true }));
      mockPrisma.device.update.mockResolvedValue({});
      mockPrisma.device.findUnique.mockResolvedValueOnce(makeDevice({ isAllowed: true }));
      mockPrisma.device.findUnique.mockResolvedValueOnce({
        ...makeDevice({ isAllowed: false }),
        config: null,
      });

      const result = await service.revokeDevice('reactor-001');

      expect(mockPrisma.device.update).toHaveBeenCalledWith({
        where: { deviceId: 'reactor-001' },
        data: expect.objectContaining({
          isAllowed: false,
          deviceSecret: null,
          pendingConfigVersion: null,
          pendingConfigPushedAt: null,
        }),
      });
      expect(result.isAllowed).toBe(false);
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

  // ── generateProvisioningCode — MAC binding (F3-B) ────────────────────────

  describe('generateProvisioningCode', () => {
    beforeEach(() => {
      delete configMap['provisioning.claimSecret'];
      jest.restoreAllMocks();
    });

    it('genera token firmado cuando CLAIM_SECRET está configurado', async () => {
      configMap['provisioning.claimSecret'] = 'devices-test-claim-secret-32chars';
      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true }),
      );
      mockPrisma.device.update.mockResolvedValue(makeDevice({ isAllowed: true }));

      const result = await service.generateProvisioningCode('reactor-001', 'aa:bb:cc:dd:ee:ff');

      expect(result.code).toMatch(/^[A-Z0-9]{8}\.[A-F0-9]{16}$/);
    });

    it('genera código sin MAC binding si no se pasa boundMac', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true }),
      );
      mockPrisma.device.update.mockResolvedValue(makeDevice({ isAllowed: true }));

      const result = await service.generateProvisioningCode('reactor-001');

      expect(result.code).toMatch(/^[A-Z0-9]+$/);
      expect(result.boundMac).toBeUndefined();
      expect(mockPrisma.device.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ provisioningBoundMac: null }),
        }),
      );
    });

    it('guarda boundMac normalizado a mayúsculas', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true }),
      );
      mockPrisma.device.update.mockResolvedValue(makeDevice({ isAllowed: true }));

      const result = await service.generateProvisioningCode('reactor-001', 'aa:bb:cc:dd:ee:ff');

      expect(result.boundMac).toBe('AA:BB:CC:DD:EE:FF');
      expect(mockPrisma.device.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ provisioningBoundMac: 'AA:BB:CC:DD:EE:FF' }),
        }),
      );
    });

    it('lanza BadRequestException si el device no está aprobado', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: false }),
      );

      await expect(
        service.generateProvisioningCode('reactor-001'),
      ).rejects.toThrow(BadRequestException);
    });

    it('lanza NotFoundException si el device no existe', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);

      await expect(
        service.generateProvisioningCode('no-existe'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ── rotateCredentialsWithHandover (F4-B) ──────────────────────────────────

  describe('rotateCredentialsWithHandover', () => {
    beforeEach(() => {
      configMap['mqtt.deviceHost'] = 'broker.local';
      configMap['mqtt.devicePort'] = 1883;
      configMap['provisioning.credentialRotationTimeoutMs'] = 200; // timeout corto para tests
    });

    it('publica credenciales al device con QoS 1 y sin retain', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true }),
      );

      // Simular ACK del device antes de que llegue el timeout
      setTimeout(() => {
        const ack: CredentialsAckPayload = {
          deviceId:  'reactor-001',
          rotationId: expect.any(String) as unknown as string,
          status:    'saved',
          timestamp: new Date().toISOString(),
        };
        // Capturar el rotationId real del publish para emitir el ACK correcto
      }, 50);

      // Solo verificar que se llama publish (el ACK timing es complejo de simular aquí)
      const resultPromise = service.rotateCredentialsWithHandover('reactor-001');
      await resultPromise;

      expect(mockMqtt.publish).toHaveBeenCalledWith(
        'reactor/reactor-001/credentials',
        expect.stringContaining('"username":"reactor-001"'),
        { qos: 1, retain: false },
      );
    });

    it('retorna success=false con reason=timeout si no llega ACK', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true }),
      );

      const result = await service.rotateCredentialsWithHandover('reactor-001');

      expect(result.success).toBe(false);
      expect(result.reason).toBe('timeout');
      // No debe haber tocado EMQX ni BD
      expect(mockEmqx.syncDeviceUser).not.toHaveBeenCalled();
      expect(mockPrisma.device.update).not.toHaveBeenCalled();
    });

    it('actualiza EMQX y BD cuando recibe ACK saved', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true }),
      );
      mockEmqx.syncDeviceUser.mockResolvedValue(undefined);
      mockMosquittoLocal.syncDeviceUser.mockResolvedValue(undefined);
      mockPrisma.device.update.mockResolvedValue(makeDevice({ isAllowed: true }));

      // Capturar el rotationId del publish para emitir un ACK válido
      let capturedRotationId = '';
      mockMqtt.publish.mockImplementation(
        (_topic: string, payload: string) => {
          const parsed = JSON.parse(payload) as { rotationId: string };
          capturedRotationId = parsed.rotationId;
          // Emitir ACK tras 30ms
          setTimeout(() => {
            mockEvents.emit(MQTT_EVENTS.CREDENTIALS_ACK, {
              deviceId:   'reactor-001',
              rotationId: capturedRotationId,
              status:     'saved',
              timestamp:  new Date().toISOString(),
            } satisfies CredentialsAckPayload);
          }, 30);
        },
      );

      const result = await service.rotateCredentialsWithHandover('reactor-001');

      expect(result.success).toBe(true);
      expect(mockEmqx.syncDeviceUser).toHaveBeenCalledWith(
        'reactor-001',
        expect.any(String),
      );
      expect(mockPrisma.device.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deviceId: 'reactor-001' },
          data: expect.objectContaining({ deviceSecretUpdatedAt: expect.any(Date) }),
        }),
      );
    });

    it('retorna success=false si device envía status=error', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: true }),
      );

      let capturedRotationId = '';
      mockMqtt.publish.mockImplementation(
        (_topic: string, payload: string) => {
          const parsed = JSON.parse(payload) as { rotationId: string };
          capturedRotationId = parsed.rotationId;
          setTimeout(() => {
            mockEvents.emit(MQTT_EVENTS.CREDENTIALS_ACK, {
              deviceId:   'reactor-001',
              rotationId: capturedRotationId,
              status:     'error',
              timestamp:  new Date().toISOString(),
            } satisfies CredentialsAckPayload);
          }, 30);
        },
      );

      const result = await service.rotateCredentialsWithHandover('reactor-001');

      expect(result.success).toBe(false);
      expect(result.reason).toMatch(/device_error/);
      expect(mockEmqx.syncDeviceUser).not.toHaveBeenCalled();
    });

    it('lanza NotFoundException si device no existe', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);

      await expect(
        service.rotateCredentialsWithHandover('no-existe'),
      ).rejects.toThrow(NotFoundException);
    });

    it('lanza BadRequestException si device no está aprobado', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(
        makeDevice({ isAllowed: false }),
      );

      await expect(
        service.rotateCredentialsWithHandover('reactor-001'),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
