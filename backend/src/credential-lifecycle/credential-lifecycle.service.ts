import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CredentialRotationStatus, Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import * as argon2 from 'argon2';
import { PrismaService } from '../prisma/prisma.service';
import {
  applyTransition,
  canStartNewRotation,
  isNonTerminalStatus,
  NON_TERMINAL_STATUSES,
  type CredentialLifecycleStatus,
} from './credential-lifecycle.states';
import {
  CREDENTIAL_LIFECYCLE_PUBLISHER,
  type CredentialLifecyclePublisher,
} from './credential-lifecycle.publisher';

export type LifecycleRotationView = {
  id: string;
  rotationId: string;
  devicePk: string;
  mqttDeviceId: string;
  status: CredentialLifecycleStatus;
  resumed: boolean;
  preparePublishedAt: Date | null;
  createdAt: Date;
};

@Injectable()
export class CredentialLifecycleService {
  private readonly logger = new Logger(CredentialLifecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(CREDENTIAL_LIFECYCLE_PUBLISHER)
    private readonly publisher: CredentialLifecyclePublisher,
  ) {}

  isLifecycleEnabled(): boolean {
    return this.config.get<boolean>('credentialLifecycle.enabled') === true;
  }

  /**
   * Inicia o reanuda (idempotente) una rotación.
   * Nunca persiste ni loguea el plaintext del secret.
   */
  async start(mqttDeviceId: string, actorUserId?: string): Promise<LifecycleRotationView> {
    if (!canStartNewRotation(this.isLifecycleEnabled())) {
      throw new ForbiddenException({
        code: 'LIFECYCLE_DISABLED',
        message: 'Credential lifecycle is disabled',
      });
    }

    const device = await this.prisma.device.findUnique({
      where: { deviceId: mqttDeviceId },
      select: { id: true, deviceId: true, isAllowed: true },
    });
    if (!device) {
      throw new NotFoundException(`Device ${mqttDeviceId} no encontrado`);
    }
    if (!device.isAllowed) {
      throw new ForbiddenException({
        code: 'DEVICE_NOT_ALLOWED',
        message: 'Device must be approved before credential lifecycle',
      });
    }

    const existing = await this.findActiveRotation(device.id);
    if (existing) {
      this.logger.log(
        `Lifecycle start idempotent — active rotation ${existing.rotationId.slice(0, 8)}… for ${mqttDeviceId}`,
      );
      return this.toView(existing, device.deviceId, true);
    }

    const rotationId = randomBytes(16).toString('hex');
    const plaintextSecret = randomBytes(24).toString('hex');
    const pendingSecretHash = await argon2.hash(plaintextSecret);

    let createdId: string;
    try {
      const txResult = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM devices WHERE id = ${device.id} FOR UPDATE
        `;

        const race = await tx.deviceCredentialRotation.findFirst({
          where: {
            deviceId: device.id,
            status: { in: [...NON_TERMINAL_STATUSES] as CredentialRotationStatus[] },
          },
        });
        if (race) {
          return { kind: 'existing' as const, row: race };
        }

        const row = await tx.deviceCredentialRotation.create({
          data: {
            rotationId,
            deviceId: device.id,
            status: CredentialRotationStatus.pending_delivery,
            pendingSecretHash,
            actorUserId: actorUserId ?? null,
          },
        });
        return { kind: 'created' as const, row };
      });

      if (txResult.kind === 'existing') {
        return this.toView(txResult.row, device.deviceId, true);
      }
      createdId = txResult.row.id;
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const again = await this.findActiveRotation(device.id);
        if (again) {
          return this.toView(again, device.deviceId, true);
        }
        throw new ConflictException({
          code: 'ROTATION_CONFLICT',
          message: 'Could not create credential rotation (unique constraint)',
        });
      }
      throw err;
    }

    try {
      await this.publisher.publishPrepare(device.deviceId, rotationId, plaintextSecret);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Prepare publish failed for rotation ${rotationId.slice(0, 8)}…: ${msg}`,
      );
      await this.markAbortedAfterPublishFailure(createdId);
      throw new ServiceUnavailableException({
        code: 'PREPARE_PUBLISH_FAILED',
        message: 'Failed to publish credential prepare',
      });
    }

    const transition = applyTransition('pending_delivery', 'prepare_published');
    if (!transition.ok || !transition.changed) {
      await this.markAbortedAfterPublishFailure(createdId);
      throw new ServiceUnavailableException({
        code: 'INVALID_STATE',
        message: 'Invalid lifecycle transition after prepare',
      });
    }

    const updated = await this.prisma.deviceCredentialRotation.update({
      where: { id: createdId },
      data: {
        status: transition.next as CredentialRotationStatus,
        preparePublishedAt: new Date(),
      },
    });

    this.logger.log(
      `Lifecycle prepare published — rotation ${rotationId.slice(0, 8)}… device ${mqttDeviceId}`,
    );

    return this.toView(updated, device.deviceId, false);
  }

  async findActiveRotation(devicePk: string) {
    return this.prisma.deviceCredentialRotation.findFirst({
      where: {
        deviceId: devicePk,
        status: { in: [...NON_TERMINAL_STATUSES] as CredentialRotationStatus[] },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Vista pública sin hashes ni secretos. */
  toPublicStatus(row: {
    rotationId: string;
    status: CredentialRotationStatus;
    preparePublishedAt: Date | null;
    savedAt: Date | null;
    commitPublishedAt: Date | null;
    finalizePublishedAt: Date | null;
    finalizedAt: Date | null;
    proofAt: Date | null;
    completedAt: Date | null;
    abortedAt: Date | null;
    failedAt: Date | null;
    reason: string | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      rotationId: row.rotationId,
      status: row.status as CredentialLifecycleStatus,
      preparePublishedAt: row.preparePublishedAt,
      savedAt: row.savedAt,
      commitPublishedAt: row.commitPublishedAt,
      finalizePublishedAt: row.finalizePublishedAt,
      finalizedAt: row.finalizedAt,
      proofAt: row.proofAt,
      completedAt: row.completedAt,
      abortedAt: row.abortedAt,
      failedAt: row.failedAt,
      reason: row.reason,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      isNonTerminal: isNonTerminalStatus(row.status as CredentialLifecycleStatus),
    };
  }

  private async markAbortedAfterPublishFailure(rotationRowId: string): Promise<void> {
    const transition = applyTransition('pending_delivery', 'crash_pre_publish');
    const next = transition.ok ? transition.next : 'aborted';
    await this.prisma.deviceCredentialRotation.update({
      where: { id: rotationRowId },
      data: {
        status: next as CredentialRotationStatus,
        abortedAt: new Date(),
        pendingSecretHash: null,
        reason: 'prepare_publish_failed',
      },
    });
  }

  private toView(
    row: {
      id: string;
      rotationId: string;
      deviceId: string;
      status: CredentialRotationStatus;
      preparePublishedAt: Date | null;
      createdAt: Date;
    },
    mqttDeviceId: string,
    resumed: boolean,
  ): LifecycleRotationView {
    return {
      id: row.id,
      rotationId: row.rotationId,
      devicePk: row.deviceId,
      mqttDeviceId,
      status: row.status as CredentialLifecycleStatus,
      resumed,
      preparePublishedAt: row.preparePublishedAt,
      createdAt: row.createdAt,
    };
  }
}
