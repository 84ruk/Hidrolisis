import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { OtaDeployStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MQTT_EVENTS, OtaStatusPayload } from '../mqtt/mqtt.types';
import { PerDeviceAsyncQueue } from '../common/per-device-async-queue';
import { OtaService } from './ota.service';
import { DevicesService } from '../devices/devices.service';
import { OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL } from './ota-remote-confirm.policy';
import { OtaRolloutStatusBridge } from './ota-rollout-status.bridge';

/**
 * Único listener MQTT OTA status + punto de entrada del watchdog (T047).
 * Serializa por deviceId (cola local) + FOR UPDATE (réplicas).
 * Bridge rollout = post-commit (T052); sin 2º @OnEvent(OTA_STATUS).
 */
@Injectable()
export class OtaStatusCoordinator {
  private readonly logger = new Logger(OtaStatusCoordinator.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: PerDeviceAsyncQueue,
    private readonly ota: OtaService,
    private readonly devices: DevicesService,
    private readonly rolloutBridge: OtaRolloutStatusBridge,
  ) {}

  @OnEvent(MQTT_EVENTS.OTA_STATUS)
  onOtaStatus(payload: OtaStatusPayload): Promise<void> {
    return this.queue
      .enqueue(payload.deviceId, () => this.processOtaStatus(payload))
      .then(() => undefined)
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `OTA status pipeline failed device="${payload.deviceId}": ${message}`,
        );
      });
  }

  async applyWatchdogTimeout(
    candidate: {
      id: string;
      updateId: string;
      deviceId: string;
    },
    now: Date = new Date(),
  ): Promise<boolean> {
    return this.queue.enqueue(candidate.deviceId, async () => {
      let emitDevice: Awaited<
        ReturnType<DevicesService['applyWatchdogDeviceStatus']>
      > = null;
      let bridged = false;

      await this.prisma.$transaction(async (tx) => {
        await this.lockDevice(tx, candidate.deviceId);

        const updated = await tx.otaDeployment.updateMany({
          where: {
            id: candidate.id,
            status: OtaDeployStatus.PENDING_CONFIRMATION,
          },
          data: {
            status: OtaDeployStatus.TIMED_OUT,
            detail: OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL,
            completedAt: now,
          },
        });

        if (updated.count === 0) {
          return;
        }

        bridged = true;
        emitDevice = await this.devices.applyWatchdogDeviceStatus(
          tx,
          candidate.deviceId,
          now,
        );

        this.logger.warn(
          `OTA timed_out (remoto no confirmado, ≠ rollback) — device="${candidate.deviceId}" updateId="${candidate.updateId}"`,
        );
      });

      if (emitDevice) {
        this.devices.emitDeviceUpdateAfterOta(emitDevice);
      }
      if (bridged) {
        await this.rolloutBridge.onDeploymentOutcome({
          deploymentId: candidate.id,
          updateId: candidate.updateId,
          status: OtaDeployStatus.TIMED_OUT,
        });
      }
      return emitDevice != null;
    });
  }

  private async processOtaStatus(payload: OtaStatusPayload): Promise<void> {
    let emitDevice: Awaited<
      ReturnType<DevicesService['applyOtaDeviceStatus']>
    > = null;
    let bridgeInput: {
      deploymentId: string;
      updateId: string;
      status: OtaDeployStatus;
      rolloutId: string | null;
    } | null = null;

    await this.prisma.$transaction(async (tx) => {
      await this.lockDevice(tx, payload.deviceId);

      const deployResult = await this.ota.applyOtaStatus(tx, payload);
      emitDevice = await this.devices.applyOtaDeviceStatus(tx, {
        deviceId: payload.deviceId,
        updateId: payload.updateId,
        rawStatus: payload.status,
        detail: payload.detail,
        firmwareVersion: payload.firmwareVersion,
        deployResult,
      });

      if (
        deployResult.kind === 'applied' &&
        deployResult.terminal &&
        deployResult.rolloutId
      ) {
        bridgeInput = {
          deploymentId: deployResult.deploymentId,
          updateId: payload.updateId,
          status: deployResult.newStatus,
          rolloutId: deployResult.rolloutId,
        };
      }
    });

    if (emitDevice) {
      this.devices.emitDeviceUpdateAfterOta(emitDevice);
      this.logger.log(
        `OTA [${payload.status}] de ${payload.deviceId} (updateId: ${payload.updateId.substring(0, 8)}...)`,
      );
    }

    if (bridgeInput) {
      await this.rolloutBridge.onDeploymentOutcome(bridgeInput);
    }
  }

  private async lockDevice(
    tx: Prisma.TransactionClient,
    deviceId: string,
  ): Promise<void> {
    await tx.$queryRaw`
      SELECT id FROM devices WHERE device_id = ${deviceId} FOR UPDATE
    `;
  }
}
