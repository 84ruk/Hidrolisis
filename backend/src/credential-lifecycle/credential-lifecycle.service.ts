import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { CredentialRotationStatus, Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import * as argon2 from 'argon2';
import { PrismaService } from '../prisma/prisma.service';
import {
  MQTT_EVENTS,
  type CredentialsLifecycleInboundPayload,
  type HeartbeatPayload,
} from '../mqtt/mqtt.types';
import {
  applyTransition,
  canAcceptConnected,
  canAcceptProofHeartbeat,
  canStartNewRotation,
  isNonTerminalStatus,
  isPendingAuthEligible,
  isProofTripleValid,
  isTerminalStatus,
  NON_TERMINAL_STATUSES,
  type CredentialLifecycleStatus,
} from './credential-lifecycle.states';
import {
  CREDENTIAL_LIFECYCLE_PUBLISHER,
  type CredentialLifecyclePublisher,
} from './credential-lifecycle.publisher';

export type LifecycleDispatchResult = {
  changed: boolean;
  status: CredentialLifecycleStatus | null;
};

export type MqttSecretAuthVia = 'current' | 'pending' | 'deny';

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

  /** Status público — sin secret/hash. */
  async getStatus(mqttDeviceId: string, rotationId?: string) {
    const device = await this.prisma.device.findUnique({
      where: { deviceId: mqttDeviceId },
      select: { id: true },
    });
    if (!device) {
      throw new NotFoundException(`Device ${mqttDeviceId} no encontrado`);
    }

    const row = rotationId
      ? await this.prisma.deviceCredentialRotation.findFirst({
          where: { rotationId, deviceId: device.id },
        })
      : await this.findActiveRotation(device.id);

    if (!row) {
      throw new NotFoundException(
        rotationId
          ? `Rotation ${rotationId} no encontrada`
          : `No hay rotación activa para ${mqttDeviceId}`,
      );
    }
    return this.toPublicStatus(row);
  }

  /**
   * Abort operator-initiated. Solo antes de pending_finalize.
   * En pending_finalize no se retira B — rechazar (reintentar finalize / fail_needs_operator).
   */
  async abort(
    mqttDeviceId: string,
    rotationId?: string,
    reason = 'operator_abort',
  ): Promise<{ rotationId: string; status: CredentialLifecycleStatus }> {
    const device = await this.prisma.device.findUnique({
      where: { deviceId: mqttDeviceId },
      select: { id: true, deviceId: true },
    });
    if (!device) {
      throw new NotFoundException(`Device ${mqttDeviceId} no encontrado`);
    }

    const row = rotationId
      ? await this.prisma.deviceCredentialRotation.findFirst({
          where: { rotationId, deviceId: device.id },
        })
      : await this.findActiveRotation(device.id);

    if (!row) {
      throw new NotFoundException(
        rotationId
          ? `Rotation ${rotationId} no encontrada`
          : `No hay rotación activa para ${mqttDeviceId}`,
      );
    }

    const current = row.status as CredentialLifecycleStatus;
    if (current === 'pending_finalize') {
      throw new ConflictException({
        code: 'ABORT_NOT_ALLOWED_IN_FINALIZE',
        message:
          'Abort not allowed in pending_finalize — retry finalize or mark failed_needs_operator',
      });
    }
    if (isTerminalStatus(current)) {
      throw new ConflictException({
        code: 'ROTATION_TERMINAL',
        message: `Rotation already terminal (${current})`,
      });
    }

    const transition = applyTransition(current, 'abort');
    if (!transition.ok || !transition.changed) {
      throw new BadRequestException({
        code: 'ABORT_INVALID',
        message: `Cannot abort from status ${current}`,
      });
    }

    await this.prisma.deviceCredentialRotation.update({
      where: { id: row.id },
      data: {
        status: transition.next as CredentialRotationStatus,
        abortedAt: new Date(),
        pendingSecretHash: null,
        reason,
      },
    });

    try {
      await this.publisher.publishAbort(device.deviceId, row.rotationId, reason);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Abort publish failed for ${row.rotationId.slice(0, 8)}…: ${msg}`);
    }

    this.logger.log(
      `Lifecycle aborted — rotation ${row.rotationId.slice(0, 8)}… device ${mqttDeviceId}`,
    );
    return { rotationId: row.rotationId, status: transition.next };
  }

  /**
   * Auth MQTT: current siempre (device autorizado); pending solo en estados elegibles.
   * Al verificar pending registra pendingAuthAt (reloj Nest), sin clocks del device.
   */
  async verifyMqttDeviceSecret(input: {
    devicePk: string;
    mqttDeviceId: string;
    currentSecretHash: string | null;
    secret: string;
    receivedAt?: Date;
  }): Promise<MqttSecretAuthVia> {
    const { devicePk, mqttDeviceId, currentSecretHash, secret } = input;
    const receivedAt = input.receivedAt ?? new Date();

    if (currentSecretHash) {
      try {
        if (await argon2.verify(currentSecretHash, secret)) {
          return 'current';
        }
      } catch {
        // hash corrupto → denegar current, probar pending
      }
    }

    const active = await this.findActiveRotation(devicePk);
    if (!active?.pendingSecretHash) {
      return 'deny';
    }
    const status = active.status as CredentialLifecycleStatus;
    if (!isPendingAuthEligible(status)) {
      return 'deny';
    }

    let pendingOk = false;
    try {
      pendingOk = await argon2.verify(active.pendingSecretHash, secret);
    } catch {
      return 'deny';
    }
    if (!pendingOk) {
      return 'deny';
    }

    if (!active.pendingAuthAt) {
      await this.prisma.deviceCredentialRotation.update({
        where: { id: active.id },
        data: { pendingAuthAt: receivedAt },
      });
      this.logger.log(
        `Lifecycle pendingAuthAt recorded — rotation ${active.rotationId.slice(0, 8)}… device ${mqttDeviceId}`,
      );
    }
    return 'pending';
  }

  @OnEvent(MQTT_EVENTS.CREDENTIALS_SAVED)
  async onCredentialsSaved(payload: CredentialsLifecycleInboundPayload): Promise<void> {
    const status = payload.status === 'error' ? 'error' : 'saved';
    await this.handleSaved(payload.deviceId, payload.rotationId, status);
  }

  @OnEvent(MQTT_EVENTS.CREDENTIALS_CONNECTED)
  async onCredentialsConnected(payload: CredentialsLifecycleInboundPayload): Promise<void> {
    await this.handleConnected(payload.deviceId, payload.rotationId);
  }

  @OnEvent(MQTT_EVENTS.CREDENTIALS_FINALIZED)
  async onCredentialsFinalized(payload: CredentialsLifecycleInboundPayload): Promise<void> {
    await this.handleFinalized(payload.deviceId, payload.rotationId);
  }

  @OnEvent(MQTT_EVENTS.HEARTBEAT)
  async onHeartbeat(payload: HeartbeatPayload): Promise<void> {
    await this.handleProofHeartbeat(payload.deviceId, new Date());
  }

  /**
   * saved → pending_broker_cutover → publish commit → pending_proof.
   * Idempotente por rotationId + estado; deviceId solo del topic (caller).
   */
  async handleSaved(
    mqttDeviceId: string,
    rotationId: string,
    savedStatus: 'saved' | 'error',
  ): Promise<LifecycleDispatchResult> {
    const row = await this.findRotationForMqttDevice(mqttDeviceId, rotationId);
    if (!row) {
      this.logger.warn(
        `Lifecycle saved ignored — rotation ${rotationId.slice(0, 8)}… not found for ${mqttDeviceId}`,
      );
      return { changed: false, status: null };
    }

    const current = row.status as CredentialLifecycleStatus;

    if (savedStatus === 'error') {
      const transition = applyTransition(current, 'saved_error');
      if (!transition.ok || !transition.changed) {
        return { changed: false, status: current };
      }
      await this.prisma.deviceCredentialRotation.update({
        where: { id: row.id },
        data: {
          status: transition.next as CredentialRotationStatus,
          abortedAt: new Date(),
          pendingSecretHash: null,
          reason: 'device_saved_error',
        },
      });
      try {
        await this.publisher.publishAbort(mqttDeviceId, rotationId, 'device_saved_error');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Abort publish after saved error failed: ${msg}`);
      }
      return { changed: true, status: transition.next };
    }

    // Ya pasó cutover/commit (o terminal) → replay idempotente, sin segundo commit.
    if (
      current === 'pending_proof' ||
      current === 'pending_finalize' ||
      isTerminalStatus(current)
    ) {
      return { changed: false, status: current };
    }

    let statusAfterSave: CredentialLifecycleStatus = current;
    let changed = false;

    if (current === 'pending_device_save') {
      const toCutover = applyTransition(current, 'saved_ok');
      if (!toCutover.ok || !toCutover.changed) {
        return { changed: false, status: current };
      }
      await this.prisma.deviceCredentialRotation.update({
        where: { id: row.id },
        data: {
          status: toCutover.next as CredentialRotationStatus,
          savedAt: new Date(),
        },
      });
      statusAfterSave = toCutover.next;
      changed = true;
    } else if (current === 'pending_broker_cutover') {
      // Replay saved o crash tras cutover: reintentar commit.
      statusAfterSave = current;
    } else {
      this.logger.warn(
        `Lifecycle saved ignored — status ${current} for ${rotationId.slice(0, 8)}…`,
      );
      return { changed: false, status: current };
    }

    try {
      await this.publisher.publishCommit(mqttDeviceId, rotationId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Commit publish failed for rotation ${rotationId.slice(0, 8)}…: ${msg}`,
      );
      return { changed, status: statusAfterSave };
    }

    const toProof = applyTransition(statusAfterSave, 'commit_published');
    if (!toProof.ok) {
      return { changed, status: statusAfterSave };
    }
    if (toProof.changed) {
      await this.prisma.deviceCredentialRotation.update({
        where: { id: row.id },
        data: {
          status: toProof.next as CredentialRotationStatus,
          commitPublishedAt: new Date(),
        },
      });
      changed = true;
    } else if (!row.commitPublishedAt) {
      await this.prisma.deviceCredentialRotation.update({
        where: { id: row.id },
        data: { commitPublishedAt: new Date() },
      });
      changed = true;
    }

    this.logger.log(
      `Lifecycle commit published — rotation ${rotationId.slice(0, 8)}… device ${mqttDeviceId}`,
    );
    return { changed, status: toProof.next };
  }

  /**
   * Registra connectedAt solo si ya existe pendingAuthAt (Nest).
   * No avanza la máquina de estados — eso es proof (C3C).
   */
  async handleConnected(
    mqttDeviceId: string,
    rotationId: string,
  ): Promise<LifecycleDispatchResult> {
    const row = await this.findRotationForMqttDevice(mqttDeviceId, rotationId);
    if (!row) {
      return { changed: false, status: null };
    }
    const current = row.status as CredentialLifecycleStatus;

    if (!canAcceptConnected(row.pendingAuthAt)) {
      this.logger.warn(
        `Lifecycle connected ignored — missing pendingAuthAt for ${rotationId.slice(0, 8)}…`,
      );
      return { changed: false, status: current };
    }

    if (current !== 'pending_proof' && current !== 'pending_finalize') {
      return { changed: false, status: current };
    }

    if (row.connectedAt) {
      return { changed: false, status: current };
    }

    await this.prisma.deviceCredentialRotation.update({
      where: { id: row.id },
      data: { connectedAt: new Date() },
    });
    this.logger.log(
      `Lifecycle connected recorded — rotation ${rotationId.slice(0, 8)}… device ${mqttDeviceId}`,
    );
    return { changed: true, status: current };
  }

  /**
   * Heartbeat Nest posterior a connectedAt completa el proof triple:
   * pending_proof → pending_finalize → publish finalize.
   * Heartbeat viejo / fuera de orden no avanza.
   */
  async handleProofHeartbeat(
    mqttDeviceId: string,
    receivedAt: Date = new Date(),
  ): Promise<LifecycleDispatchResult> {
    const device = await this.prisma.device.findUnique({
      where: { deviceId: mqttDeviceId },
      select: { id: true, deviceId: true },
    });
    if (!device) {
      return { changed: false, status: null };
    }

    const row = await this.findActiveRotation(device.id);
    if (!row) {
      return { changed: false, status: null };
    }

    const current = row.status as CredentialLifecycleStatus;

    // Recovery ligero: ya en finalize sin publish → reintentar finalize
    if (current === 'pending_finalize' && !row.finalizePublishedAt) {
      try {
        await this.publisher.publishFinalize(device.deviceId, row.rotationId);
        await this.prisma.deviceCredentialRotation.update({
          where: { id: row.id },
          data: { finalizePublishedAt: new Date() },
        });
        return { changed: true, status: current };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Finalize re-publish failed: ${msg}`);
        return { changed: false, status: current };
      }
    }

    if (current !== 'pending_proof') {
      return { changed: false, status: current };
    }

    if (!canAcceptProofHeartbeat(row.connectedAt, receivedAt)) {
      return { changed: false, status: current };
    }

    const clocks = {
      pendingAuthAt: row.pendingAuthAt,
      connectedAt: row.connectedAt,
      proofHeartbeatAt: receivedAt,
    };
    if (!isProofTripleValid(clocks)) {
      return { changed: false, status: current };
    }

    const transition = applyTransition(current, 'proof_triple_ok');
    if (!transition.ok || !transition.changed) {
      return { changed: false, status: current };
    }

    await this.prisma.deviceCredentialRotation.update({
      where: { id: row.id },
      data: {
        status: transition.next as CredentialRotationStatus,
        proofHeartbeatAt: receivedAt,
        proofAt: receivedAt,
      },
    });

    try {
      await this.publisher.publishFinalize(device.deviceId, row.rotationId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Finalize publish failed for rotation ${row.rotationId.slice(0, 8)}…: ${msg}`,
      );
      return { changed: true, status: transition.next };
    }

    await this.prisma.deviceCredentialRotation.update({
      where: { id: row.id },
      data: { finalizePublishedAt: new Date() },
    });

    this.logger.log(
      `Lifecycle proof ok → finalize — rotation ${row.rotationId.slice(0, 8)}… device ${mqttDeviceId}`,
    );
    return { changed: true, status: transition.next };
  }

  /**
   * finalized en pending_finalize: promueve pending → Device.deviceSecret y completa.
   * Idempotente; nunca retira A antes de este punto.
   */
  async handleFinalized(
    mqttDeviceId: string,
    rotationId: string,
  ): Promise<LifecycleDispatchResult> {
    const device = await this.prisma.device.findUnique({
      where: { deviceId: mqttDeviceId },
      select: { id: true },
    });
    if (!device) {
      return { changed: false, status: null };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const row = await tx.deviceCredentialRotation.findFirst({
        where: { rotationId, deviceId: device.id },
      });
      if (!row) {
        return { changed: false, status: null as CredentialLifecycleStatus | null };
      }

      const current = row.status as CredentialLifecycleStatus;
      if (current === 'completed') {
        return { changed: false, status: current };
      }
      if (current !== 'pending_finalize') {
        return { changed: false, status: current };
      }
      if (!row.pendingSecretHash) {
        this.logger.error(
          `Lifecycle finalized missing pending hash — rotation ${rotationId.slice(0, 8)}…`,
        );
        return { changed: false, status: current };
      }

      const transition = applyTransition(current, 'finalized');
      if (!transition.ok || !transition.changed) {
        return { changed: false, status: current };
      }

      const now = new Date();
      // Promueve B → A solo aquí; A anterior se reemplaza, no se borra antes.
      await tx.device.update({
        where: { id: device.id },
        data: {
          deviceSecret: row.pendingSecretHash,
          deviceSecretUpdatedAt: now,
        },
      });

      await tx.deviceCredentialRotation.update({
        where: { id: row.id },
        data: {
          status: transition.next as CredentialRotationStatus,
          pendingSecretHash: null,
          finalizedAt: row.finalizedAt ?? now,
          completedAt: now,
        },
      });

      return { changed: true, status: transition.next };
    });

    if (result.changed) {
      this.logger.log(
        `Lifecycle completed (hash promoted) — rotation ${rotationId.slice(0, 8)}… device ${mqttDeviceId}`,
      );
    } else if (result.status && result.status !== 'pending_finalize' && result.status !== 'completed') {
      this.logger.warn(
        `Lifecycle finalized ignored — status ${result.status} for ${rotationId.slice(0, 8)}…`,
      );
    }
    return result;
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

  /**
   * Resuelve rotación por MQTT deviceId (topic) + rotationId.
   * Nunca usa deviceId del JSON como identidad.
   */
  private async findRotationForMqttDevice(mqttDeviceId: string, rotationId: string) {
    const device = await this.prisma.device.findUnique({
      where: { deviceId: mqttDeviceId },
      select: { id: true },
    });
    if (!device) return null;

    return this.prisma.deviceCredentialRotation.findFirst({
      where: {
        rotationId,
        deviceId: device.id,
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
