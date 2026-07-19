import { Injectable, Logger } from '@nestjs/common';
import {
  OtaDeployStatus,
  OtaDispatchState,
  OtaRolloutStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isBlockingDeployStatus } from './ota-rollout.policy';

export type DeploymentOutcomeInput = {
  deploymentId: string;
  updateId: string;
  status: OtaDeployStatus | string;
  rolloutId?: string | null;
};

/**
 * T052 §5 — Bridge post-commit tras T047 / watchdog.
 * Durable: `rolloutBridgeAppliedAt` null = pendiente; recoverPending reintenta.
 * NO registra @OnEvent(OTA_STATUS).
 */
@Injectable()
export class OtaRolloutStatusBridge {
  private readonly logger = new Logger(OtaRolloutStatusBridge.name);

  constructor(private readonly prisma: PrismaService) {}

  async onDeploymentOutcome(input: DeploymentOutcomeInput): Promise<void> {
    await this.applyOnce(input.deploymentId, input.updateId, input.status, input.rolloutId);
  }

  /**
   * Recupera bridges perdidos (crash tras commit T047 / fallo in-memory).
   * Idempotente: solo filas con rolloutBridgeAppliedAt IS NULL.
   */
  async recoverPending(limit = 50): Promise<number> {
    const pending = await this.prisma.otaDeployment.findMany({
      where: {
        rolloutId: { not: null },
        rolloutBridgeAppliedAt: null,
        status: {
          in: [
            OtaDeployStatus.FAILED,
            OtaDeployStatus.ROLLED_BACK,
            OtaDeployStatus.TIMED_OUT,
            OtaDeployStatus.GATE_SKIPPED,
          ],
        },
      },
      select: {
        id: true,
        updateId: true,
        status: true,
        rolloutId: true,
      },
      take: limit,
      orderBy: { completedAt: 'asc' },
    });

    let n = 0;
    for (const row of pending) {
      await this.applyOnce(row.id, row.updateId, row.status, row.rolloutId);
      n += 1;
    }
    return n;
  }

  private async applyOnce(
    deploymentId: string,
    updateId: string,
    status: OtaDeployStatus | string,
    rolloutIdHint?: string | null,
  ): Promise<void> {
    const dep = await this.prisma.otaDeployment.findUnique({
      where: { id: deploymentId },
      select: {
        id: true,
        rolloutId: true,
        status: true,
        rolloutBridgeAppliedAt: true,
      },
    });
    if (!dep?.rolloutId) {
      return;
    }
    if (dep.rolloutBridgeAppliedAt) {
      return; // idempotente
    }

    const rolloutId = rolloutIdHint ?? dep.rolloutId;
    const effectiveStatus = status || dep.status;

    if (effectiveStatus === OtaDeployStatus.GATE_SKIPPED) {
      await this.prisma.$transaction(async (tx) => {
        await tx.otaRolloutMembership.updateMany({
          where: { deploymentId },
          data: { dispatchState: OtaDispatchState.SKIPPED },
        });
        await tx.otaDeployment.updateMany({
          where: { id: deploymentId, rolloutBridgeAppliedAt: null },
          data: { rolloutBridgeAppliedAt: new Date() },
        });
      });
      return;
    }

    if (!isBlockingDeployStatus(effectiveStatus)) {
      // Éxito / no-bloqueante: marcar bridge aplicado para no reintentar.
      if (
        effectiveStatus === OtaDeployStatus.CONFIRMED ||
        effectiveStatus === OtaDeployStatus.SUCCESS
      ) {
        await this.prisma.otaDeployment.updateMany({
          where: { id: deploymentId, rolloutBridgeAppliedAt: null },
          data: { rolloutBridgeAppliedAt: new Date() },
        });
      }
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM ota_rollouts WHERE id = ${rolloutId} FOR UPDATE`;

      const stamped = await tx.otaDeployment.updateMany({
        where: { id: deploymentId, rolloutBridgeAppliedAt: null },
        data: { rolloutBridgeAppliedAt: new Date() },
      });
      if (stamped.count === 0) {
        return; // otra réplica ya aplicó
      }

      const updated = await tx.otaRollout.updateMany({
        where: {
          id: rolloutId,
          status: {
            in: [OtaRolloutStatus.RUNNING, OtaRolloutStatus.PAUSED],
          },
        },
        data: {
          status: OtaRolloutStatus.BLOCKED,
          blockedReason: `deployment_${String(effectiveStatus).toLowerCase()}`,
        },
      });

      if (updated.count > 0) {
        this.logger.warn(
          `OTA rollout BLOCKED — rollout="${rolloutId}" updateId="${updateId}" status="${effectiveStatus}"`,
        );
      }
    });
  }
}
