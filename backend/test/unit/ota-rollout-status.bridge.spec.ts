/**
 * T052 — Bridge durable + recoverPending.
 */
import { Test } from '@nestjs/testing';
import { OtaDeployStatus, OtaRolloutStatus } from '@prisma/client';
import { OtaRolloutStatusBridge } from '../../src/ota/ota-rollout-status.bridge';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('OtaRolloutStatusBridge (T052 durable)', () => {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'r1' }]),
    otaRollout: { updateMany: jest.fn() },
    otaDeployment: { updateMany: jest.fn() },
    otaRolloutMembership: { updateMany: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    otaDeployment: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    otaRolloutMembership: { updateMany: jest.fn() },
  };

  let bridge: OtaRolloutStatusBridge;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        OtaRolloutStatusBridge,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    bridge = module.get(OtaRolloutStatusBridge);
  });

  it('FAILED → BLOCKED + stamp bridgeAppliedAt', async () => {
    prisma.otaDeployment.findUnique.mockResolvedValue({
      id: 'dep',
      rolloutId: 'r1',
      status: OtaDeployStatus.FAILED,
      rolloutBridgeAppliedAt: null,
    });
    tx.otaDeployment.updateMany.mockResolvedValue({ count: 1 });
    tx.otaRollout.updateMany.mockResolvedValue({ count: 1 });

    await bridge.onDeploymentOutcome({
      deploymentId: 'dep',
      updateId: 'u',
      status: OtaDeployStatus.FAILED,
      rolloutId: 'r1',
    });

    expect(tx.otaDeployment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'dep', rolloutBridgeAppliedAt: null },
      }),
    );
    expect(tx.otaRollout.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: OtaRolloutStatus.BLOCKED }),
      }),
    );
  });

  it.each([
    OtaDeployStatus.TIMED_OUT,
    OtaDeployStatus.ROLLED_BACK,
  ] as const)('%s → BLOCKED (T053)', async (status) => {
    prisma.otaDeployment.findUnique.mockResolvedValue({
      id: 'dep',
      rolloutId: 'r1',
      status,
      rolloutBridgeAppliedAt: null,
    });
    tx.otaDeployment.updateMany.mockResolvedValue({ count: 1 });
    tx.otaRollout.updateMany.mockResolvedValue({ count: 1 });

    await bridge.onDeploymentOutcome({
      deploymentId: 'dep',
      updateId: 'u',
      status,
    });

    expect(tx.otaRollout.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: OtaRolloutStatus.BLOCKED,
          blockedReason: `deployment_${String(status).toLowerCase()}`,
        }),
      }),
    );
  });

  it('GATE_SKIPPED → membership SKIPPED; no BLOCKED (T053)', async () => {
    prisma.otaDeployment.findUnique.mockResolvedValue({
      id: 'dep',
      rolloutId: 'r1',
      status: OtaDeployStatus.GATE_SKIPPED,
      rolloutBridgeAppliedAt: null,
    });

    await bridge.onDeploymentOutcome({
      deploymentId: 'dep',
      updateId: 'u',
      status: OtaDeployStatus.GATE_SKIPPED,
    });

    expect(tx.otaRolloutMembership.updateMany).toHaveBeenCalled();
    expect(tx.otaRollout.updateMany).not.toHaveBeenCalled();
  });

  it('CONFIRMED → stamp bridge; no BLOCKED (T053)', async () => {
    prisma.otaDeployment.findUnique.mockResolvedValue({
      id: 'dep',
      rolloutId: 'r1',
      status: OtaDeployStatus.CONFIRMED,
      rolloutBridgeAppliedAt: null,
    });
    prisma.otaDeployment.updateMany.mockResolvedValue({ count: 1 });

    await bridge.onDeploymentOutcome({
      deploymentId: 'dep',
      updateId: 'u',
      status: OtaDeployStatus.CONFIRMED,
    });

    expect(prisma.otaDeployment.updateMany).toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('idempotente si bridgeAppliedAt ya set', async () => {
    prisma.otaDeployment.findUnique.mockResolvedValue({
      id: 'dep',
      rolloutId: 'r1',
      status: OtaDeployStatus.FAILED,
      rolloutBridgeAppliedAt: new Date(),
    });
    await bridge.onDeploymentOutcome({
      deploymentId: 'dep',
      updateId: 'u',
      status: OtaDeployStatus.FAILED,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('recoverPending procesa filas sin bridgeAppliedAt', async () => {
    prisma.otaDeployment.findMany.mockResolvedValue([
      {
        id: 'dep',
        updateId: 'u',
        status: OtaDeployStatus.TIMED_OUT,
        rolloutId: 'r1',
      },
    ]);
    prisma.otaDeployment.findUnique.mockResolvedValue({
      id: 'dep',
      rolloutId: 'r1',
      status: OtaDeployStatus.TIMED_OUT,
      rolloutBridgeAppliedAt: null,
    });
    tx.otaDeployment.updateMany.mockResolvedValue({ count: 1 });
    tx.otaRollout.updateMany.mockResolvedValue({ count: 1 });

    const n = await bridge.recoverPending(10);
    expect(n).toBe(1);
    expect(tx.otaRollout.updateMany).toHaveBeenCalled();
  });

  it('bridge fallido recuperable: recoverPending reintenta', async () => {
    // Primera llamada: stamp falla (count 0) — simula carrera
    prisma.otaDeployment.findUnique.mockResolvedValue({
      id: 'dep',
      rolloutId: 'r1',
      status: OtaDeployStatus.FAILED,
      rolloutBridgeAppliedAt: null,
    });
    tx.otaDeployment.updateMany.mockResolvedValueOnce({ count: 0 });

    await bridge.onDeploymentOutcome({
      deploymentId: 'dep',
      updateId: 'u',
      status: OtaDeployStatus.FAILED,
    });
    expect(tx.otaRollout.updateMany).not.toHaveBeenCalled();

    // recover: ahora stamp OK
    prisma.otaDeployment.findMany.mockResolvedValue([
      {
        id: 'dep',
        updateId: 'u',
        status: OtaDeployStatus.FAILED,
        rolloutId: 'r1',
      },
    ]);
    tx.otaDeployment.updateMany.mockResolvedValue({ count: 1 });
    tx.otaRollout.updateMany.mockResolvedValue({ count: 1 });

    await bridge.recoverPending();
    expect(tx.otaRollout.updateMany).toHaveBeenCalled();
  });
});
