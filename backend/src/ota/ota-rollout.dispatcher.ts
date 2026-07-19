import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OtaDispatchState } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  OtaService,
  ManifestExpiredError,
} from './ota.service';
import { OtaRolloutStatusBridge } from './ota-rollout-status.bridge';

export type DispatchNextResult =
  | { outcome: 'dispatch_disabled' }
  | { outcome: 'noop'; reason: string }
  | {
      outcome: 'gate_skipped';
      membershipId: string;
      deploymentId: string;
      updateId: string;
      deviceId: string;
      detail: string;
    }
  | {
      outcome: 'published';
      membershipId: string;
      deploymentId: string;
      updateId: string;
      deviceId: string;
      claimId: string;
      replay: boolean;
    }
  | {
      outcome: 'publish_failed';
      membershipId: string;
      deploymentId: string;
      updateId: string;
      deviceId: string;
      claimId: string;
      error: string;
    }
  | {
      outcome: 'manifest_expired';
      membershipId: string;
      deploymentId: string;
      updateId: string;
      deviceId: string;
    };

type PublishWork = {
  membershipId: string;
  deploymentId: string;
  updateId: string;
  deviceId: string;
  claimId: string;
  replay: boolean;
};

/**
 * T052 — Único path de fan-out MQTT desde memberships.
 * Default: OTA_ROLLOUT_DISPATCH_ENABLED=false → cero publish.
 */
@Injectable()
export class OtaRolloutDispatcher {
  private readonly logger = new Logger(OtaRolloutDispatcher.name);
  private readonly dispatchEnabled: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ota: OtaService,
    private readonly config: ConfigService,
    private readonly bridge: OtaRolloutStatusBridge,
  ) {
    this.dispatchEnabled =
      this.config.get<boolean>('ota.rolloutDispatchEnabled') === true;
  }

  isDispatchEnabled(): boolean {
    return this.dispatchEnabled;
  }

  async dispatchNext(rolloutId: string): Promise<DispatchNextResult> {
    if (!this.dispatchEnabled) {
      return { outcome: 'dispatch_disabled' };
    }

    await this.bridge.recoverPending(20);

    const stuck = await this.findStuckPublishable(rolloutId);
    if (stuck) {
      return this.publishAndComplete(stuck);
    }

    const claimed = await this.ota.claimNextMembershipAtomic(rolloutId);
    if (!claimed) {
      return { outcome: 'noop', reason: 'no_work' };
    }
    if (claimed.kind === 'gate_skipped') {
      return {
        outcome: 'gate_skipped',
        membershipId: claimed.membershipId,
        deploymentId: claimed.deploymentId,
        updateId: claimed.updateId,
        deviceId: claimed.deviceId,
        detail: claimed.detail,
      };
    }
    return this.publishAndComplete({
      membershipId: claimed.membershipId,
      deploymentId: claimed.deploymentId,
      updateId: claimed.updateId,
      deviceId: claimed.deviceId,
      claimId: claimed.claimId,
      replay: false,
    });
  }

  private async publishAndComplete(
    work: PublishWork,
  ): Promise<DispatchNextResult> {
    try {
      await this.ota.publishDeployTrigger(work.deploymentId);
    } catch (err: unknown) {
      if (err instanceof ManifestExpiredError || (err instanceof Error && err.name === 'ManifestExpiredError')) {
        await this.bridge.onDeploymentOutcome({
          deploymentId: work.deploymentId,
          updateId: work.updateId,
          status: 'FAILED',
        });
        return {
          outcome: 'manifest_expired',
          membershipId: work.membershipId,
          deploymentId: work.deploymentId,
          updateId: work.updateId,
          deviceId: work.deviceId,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `OTA dispatch publish failed — membership="${work.membershipId}" updateId="${work.updateId}": ${message}`,
      );
      return {
        outcome: 'publish_failed',
        ...work,
        error: message,
      };
    }

    const now = new Date();
    await this.prisma.otaRolloutMembership.updateMany({
      where: {
        id: work.membershipId,
        dispatchState: OtaDispatchState.CLAIMED,
      },
      data: {
        dispatchState: OtaDispatchState.PUBLISHED,
        triggerPublishedAt: now,
        claimLeaseUntil: null,
      },
    });

    return { outcome: 'published', ...work };
  }

  private async findStuckPublishable(
    rolloutId: string,
  ): Promise<PublishWork | null> {
    const stuck = await this.prisma.otaRolloutMembership.findFirst({
      where: {
        rolloutId,
        dispatchState: OtaDispatchState.CLAIMED,
        triggerPublishedAt: null,
        deploymentId: { not: null },
      },
      orderBy: { ordinal: 'asc' },
      include: {
        deployment: { select: { id: true, updateId: true } },
      },
    });
    if (!stuck?.deploymentId || !stuck.deployment) {
      return null;
    }
    return {
      membershipId: stuck.id,
      deploymentId: stuck.deploymentId,
      updateId: stuck.deployment.updateId,
      deviceId: stuck.deviceId,
      claimId: stuck.claimId ?? 'replay',
      replay: true,
    };
  }
}

/** Re-export para tests / callers. */
export { OTA_DISPATCH_CLAIM_LEASE_MS } from './ota.service';
