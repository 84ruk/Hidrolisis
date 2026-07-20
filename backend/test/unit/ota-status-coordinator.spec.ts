import { Test } from '@nestjs/testing';
import { DeviceStatus, OtaDeployStatus } from '@prisma/client';
import { OtaStatusCoordinator } from '../../src/ota/ota-status.coordinator';
import { OtaConfirmationWatchdog } from '../../src/ota/ota-confirmation-watchdog';
import { OtaService } from '../../src/ota/ota.service';
import { DevicesService } from '../../src/devices/devices.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PerDeviceAsyncQueue } from '../../src/common/per-device-async-queue';
import { OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL } from '../../src/ota/ota-remote-confirm.policy';
import { OtaRolloutStatusBridge } from '../../src/ota/ota-rollout-status.bridge';

describe('OtaStatusCoordinator / Watchdog (T047)', () => {
  const mockTx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'x' }]),
    otaDeployment: {
      updateMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    device: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    firmwareRelease: { findUnique: jest.fn() },
  };

  const mockPrisma = {
    $transaction: jest.fn(async (fn: (tx: typeof mockTx) => Promise<unknown>) =>
      fn(mockTx),
    ),
  };

  const mockOta = {
    applyOtaStatus: jest.fn(),
    findExpiredPendingConfirmations: jest.fn(),
    getConfirmWatchdogIntervalMs: jest.fn().mockReturnValue(60_000),
    getRemoteConfirmTimeoutMs: jest.fn().mockReturnValue(900_000),
  };

  const mockDevices = {
    applyOtaDeviceStatus: jest.fn(),
    applyWatchdogDeviceStatus: jest.fn(),
    emitDeviceUpdateAfterOta: jest.fn(),
  };

  const mockBridge = {
    onDeploymentOutcome: jest.fn().mockResolvedValue(undefined),
    recoverPending: jest.fn().mockResolvedValue(0),
  };

  let coordinator: OtaStatusCoordinator;
  let watchdog: OtaConfirmationWatchdog;
  let queue: PerDeviceAsyncQueue;

  beforeEach(async () => {
    jest.clearAllMocks();
    queue = new PerDeviceAsyncQueue();
    const module = await Test.createTestingModule({
      providers: [
        OtaStatusCoordinator,
        OtaConfirmationWatchdog,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: PerDeviceAsyncQueue, useValue: queue },
        { provide: OtaService, useValue: mockOta },
        { provide: DevicesService, useValue: mockDevices },
        { provide: OtaRolloutStatusBridge, useValue: mockBridge },
      ],
    }).compile();

    coordinator = module.get(OtaStatusCoordinator);
    watchdog = module.get(OtaConfirmationWatchdog);
  });

  afterEach(() => {
    watchdog.onModuleDestroy();
  });

  it('processOtaStatus: apply deployment luego device; WS post-commit', async () => {
    mockOta.applyOtaStatus.mockResolvedValue({
      kind: 'applied',
      deploymentId: 'dep',
      firmwareId: 'fw',
      previousStatus: 'PENDING',
      newStatus: OtaDeployStatus.GATE_SKIPPED,
      terminal: true,
      mapped: 'GATE_SKIPPED',
      rolloutId: null,
    });
    const deviceRow = { deviceId: 'reactor-001', status: DeviceStatus.ONLINE };
    mockDevices.applyOtaDeviceStatus.mockResolvedValue(deviceRow);

    await (coordinator as unknown as { processOtaStatus: (p: unknown) => Promise<void> }).processOtaStatus({
      deviceId: 'reactor-001',
      updateId: 'upd-1',
      status: 'skipped',
      detail: 'commissioning_active',
    });

    expect(mockTx.$queryRaw).toHaveBeenCalled();
    expect(mockOta.applyOtaStatus).toHaveBeenCalled();
    expect(mockDevices.applyOtaDeviceStatus).toHaveBeenCalled();
    expect(mockDevices.emitDeviceUpdateAfterOta).toHaveBeenCalledWith(deviceRow);
    expect(mockBridge.onDeploymentOutcome).not.toHaveBeenCalled();
  });

  it('bridge post-commit solo si terminal + rolloutId (sin 2º listener MQTT)', async () => {
    mockOta.applyOtaStatus.mockResolvedValue({
      kind: 'applied',
      deploymentId: 'dep-r',
      firmwareId: 'fw',
      previousStatus: 'APPLYING',
      newStatus: OtaDeployStatus.FAILED,
      terminal: true,
      mapped: 'FAILED',
      rolloutId: 'roll-1',
    });
    mockDevices.applyOtaDeviceStatus.mockResolvedValue({
      deviceId: 'reactor-001',
      status: DeviceStatus.ONLINE,
    });

    await (
      coordinator as unknown as {
        processOtaStatus: (p: unknown) => Promise<void>;
      }
    ).processOtaStatus({
      deviceId: 'reactor-001',
      updateId: 'upd-fail',
      status: 'failed',
    });

    expect(mockBridge.onDeploymentOutcome).toHaveBeenCalledWith({
      deploymentId: 'dep-r',
      updateId: 'upd-fail',
      status: OtaDeployStatus.FAILED,
      rolloutId: 'roll-1',
    });
  });

  it('watchdog: segunda réplica no-op si ya no PENDING_CONFIRMATION', async () => {
    mockTx.otaDeployment.updateMany.mockResolvedValue({ count: 0 });

    const ok = await coordinator.applyWatchdogTimeout({
      id: 'dep-1',
      updateId: 'upd-1',
      deviceId: 'reactor-001',
    });

    expect(ok).toBe(false);
    expect(mockDevices.applyWatchdogDeviceStatus).not.toHaveBeenCalled();
    expect(mockDevices.emitDeviceUpdateAfterOta).not.toHaveBeenCalled();
  });

  it('watchdog tick: delega candidatos al coordinador', async () => {
    mockOta.findExpiredPendingConfirmations.mockResolvedValue([
      { id: 'dep-1', updateId: 'upd-1', deviceId: 'reactor-001', pendingConfirmationAt: new Date() },
    ]);
    mockTx.otaDeployment.updateMany.mockResolvedValue({ count: 1 });
    mockDevices.applyWatchdogDeviceStatus.mockResolvedValue({
      deviceId: 'reactor-001',
      status: DeviceStatus.ONLINE,
    });

    const n = await watchdog.tick(new Date());
    expect(n).toBe(1);
    expect(mockTx.otaDeployment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'dep-1',
          status: OtaDeployStatus.PENDING_CONFIRMATION,
        },
        data: expect.objectContaining({
          status: OtaDeployStatus.TIMED_OUT,
          detail: OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL,
        }),
      }),
    );
    expect(mockBridge.onDeploymentOutcome).toHaveBeenCalledWith({
      deploymentId: 'dep-1',
      updateId: 'upd-1',
      status: OtaDeployStatus.TIMED_OUT,
    });
  });

  it('watchdog no solapa ticks concurrentes', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    mockOta.findExpiredPendingConfirmations.mockImplementation(async () => {
      await gate;
      return [];
    });

    const t1 = watchdog.tick();
    const t2 = watchdog.tick();
    release();
    const [n1, n2] = await Promise.all([t1, t2]);
    expect(n1 + n2).toBe(0);
    expect(mockOta.findExpiredPendingConfirmations).toHaveBeenCalledTimes(1);
  });

  it('serializa verifying + downloading + skipped en el mismo deviceId', async () => {
    const order: string[] = [];
    mockOta.applyOtaStatus.mockImplementation(async (_tx: unknown, p: { status: string }) => {
      order.push(`ota:${p.status}`);
      return {
        kind: 'applied',
        deploymentId: 'dep',
        firmwareId: 'fw',
        previousStatus: 'PENDING',
        newStatus:
          p.status === 'skipped'
            ? OtaDeployStatus.GATE_SKIPPED
            : OtaDeployStatus.DOWNLOADING,
        terminal: p.status === 'skipped',
        mapped: p.status === 'skipped' ? 'GATE_SKIPPED' : 'DOWNLOADING',
        rolloutId: null,
      };
    });
    mockDevices.applyOtaDeviceStatus.mockImplementation(async (_tx: unknown, input: { rawStatus: string }) => {
      order.push(`dev:${input.rawStatus}`);
      return { deviceId: 'reactor-001', status: DeviceStatus.ONLINE };
    });

    const process = (
      coordinator as unknown as {
        processOtaStatus: (p: {
          deviceId: string;
          updateId: string;
          status: string;
        }) => Promise<void>;
      }
    ).processOtaStatus.bind(coordinator);

    await Promise.all([
      queue.enqueue('reactor-001', () =>
        process({ deviceId: 'reactor-001', updateId: 'u1', status: 'verifying' }),
      ),
      queue.enqueue('reactor-001', () =>
        process({
          deviceId: 'reactor-001',
          updateId: 'u1',
          status: 'downloading',
        }),
      ),
      queue.enqueue('reactor-001', () =>
        process({
          deviceId: 'reactor-001',
          updateId: 'u1',
          status: 'skipped',
        }),
      ),
    ]);

    expect(order).toEqual([
      'ota:verifying',
      'dev:verifying',
      'ota:downloading',
      'dev:downloading',
      'ota:skipped',
      'dev:skipped',
    ]);
  });
});
