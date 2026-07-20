import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OtaDeployStatus, OtaDispatchState, OtaRolloutStatus, Prisma } from '@prisma/client';
import { createHash, createPublicKey, randomBytes, randomUUID } from 'crypto';
import { createReadStream, existsSync } from 'fs';
import { mkdir, unlink, writeFile } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { MqttService } from '../mqtt/mqtt.service';
import { OtaStatusPayload } from '../mqtt/mqtt.types';
import { UploadFirmwareDto } from './dto/ota.dto';
import type { ReadStream } from 'fs';
import {
  OTA_STATUS_GATE_SKIPPED,
  resolveOtaDeployStatusUpdate,
} from './ota-deploy-status.machine';
import {
  isRemoteConfirmTimedOut,
  OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES,
  OTA_REMOTE_CONFIRM_TIMEOUT_MS,
} from './ota-remote-confirm.policy';
import {
  artifactRefFromSha256,
  assertArtifactRefMatchesSha256,
  isDownloadHostAllowed,
  toManifestTimestamp,
  type OtaManifestFields,
} from './ota-manifest.canonical';
import { signOtaManifest, verifyOtaManifest } from './ota-manifest.crypto';
import {
  manifestPrivateKeyConfigMessage,
  resolveManifestPrivateKeyPem,
} from './ota-manifest-private-key';
import {
  resolveSecretsAtRestKey,
  sealSecret,
  unsealSecret,
  isSealedSecretBlob,
  SealedSecretError,
} from '../common/secrets/sealed-secret';
import {
  isManifestExpired,
  parseOtaTriggerPayloadPlain,
  type OtaTriggerPayloadPlain,
} from './ota-trigger-payload';
import { computeOtaDownloadDeadlines } from './ota-timeouts.policy';
import {
  evaluateOtaEligibilityGate,
  type OtaEligibilityValue,
} from './ota-eligibility-gate';
import { membershipOccupiesInFlightSlot } from './ota-rollout.policy';

/** Error de dominio: no publicar manifest vencido (recovery → FAILED/BLOCKED). */
export class ManifestExpiredError extends Error {
  constructor() {
    super('manifest_expired');
    this.name = 'ManifestExpiredError';
  }
}

/** Lease de claim (ms). Compartido OtaService↔Dispatcher (sin ciclo de imports). */
export const OTA_DISPATCH_CLAIM_LEASE_MS = 5 * 60_000;

export type OtaApplyStatusResult =
  | { kind: 'unknown_update' }
  | { kind: 'noop'; reason: 'terminal' | 'noop' | 'obsolete_non_terminal' }
  | {
      kind: 'applied';
      deploymentId: string;
      firmwareId: string;
      previousStatus: string;
      newStatus: OtaDeployStatus;
      terminal: boolean;
      mapped: string;
      /** Presente si el deploy pertenece a un rollout (bridge T052). */
      rolloutId: string | null;
    };

export type CreateDeploymentForDeviceResult =
  | {
      kind: 'gate_skipped';
      deploymentId: string;
      updateId: string;
      firmwareVersion: string;
      deviceId: string;
      detail: string;
      status: typeof OTA_STATUS_GATE_SKIPPED;
    }
  | {
      kind: 'ready';
      deploymentId: string;
      updateId: string;
      firmwareVersion: string;
      deviceId: string;
      status: OtaDeployStatus;
      tokenExpiresAt: Date;
      deployedAt: Date;
      expiresAt: string;
    };

@Injectable()
export class OtaService implements OnModuleInit {
  private readonly logger = new Logger(OtaService.name);
  private readonly storagePath: string;
  private readonly baseUrl: string;
  private readonly tokenExpiryMinutes: number;
  private readonly remoteConfirmTimeoutMs: number;
  private readonly confirmWatchdogIntervalMs: number;
  private readonly manifestWindowMinutes: number;
  private readonly manifestKeyId: string;
  private readonly manifestChannel: string;
  private readonly manifestPrivateKeyPem: string | undefined;
  private readonly manifestPrivateKeySource: 'pem' | 'file' | undefined;
  private readonly manifestPrivateKeyResolveFailure:
    | 'missing'
    | 'both'
    | 'file_unreadable'
    | 'file_empty'
    | undefined;
  private readonly downloadHostAllowlist: string;
  private readonly secretsAtRestKey: Buffer;
  private readonly secretsAtRestSource: 'secrets_at_rest_key' | 'jwt_lab_fallback';

  constructor(
    private readonly prisma: PrismaService,
    private readonly mqtt: MqttService,
    private readonly config: ConfigService,
  ) {
    this.storagePath =
      this.config.get<string>('ota.storagePath') ?? join(process.cwd(), 'ota-uploads');
    this.baseUrl           = this.config.get<string>('ota.baseUrl')!;
    this.tokenExpiryMinutes = this.config.get<number>('ota.tokenExpiryMinutes') ?? 60;

    const confirmMinutes =
      this.config.get<number>('ota.remoteConfirmTimeoutMinutes') ??
      OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES;
    this.remoteConfirmTimeoutMs =
      confirmMinutes > 0
        ? confirmMinutes * 60 * 1000
        : OTA_REMOTE_CONFIRM_TIMEOUT_MS;

    const watchdogMs = this.config.get<number>('ota.confirmWatchdogIntervalMs');
    this.confirmWatchdogIntervalMs =
      watchdogMs && watchdogMs >= 10_000 ? watchdogMs : 60_000;

    this.manifestWindowMinutes =
      this.config.get<number>('ota.manifestWindowMinutes') ?? 15;
    this.manifestKeyId =
      this.config.get<string>('ota.manifestKeyId') ?? 'root-test-1';
    this.manifestChannel =
      this.config.get<string>('ota.manifestChannel') ?? 'stable';
    const keyResolved = resolveManifestPrivateKeyPem({
      pemFromEnv: this.config.get<string>('ota.manifestPrivateKeyPem'),
      filePathFromEnv: this.config.get<string>('ota.manifestPrivateKeyFile'),
    });
    if (keyResolved.ok) {
      this.manifestPrivateKeyPem = keyResolved.pem;
      this.manifestPrivateKeySource = keyResolved.source;
      this.manifestPrivateKeyResolveFailure = undefined;
    } else {
      this.manifestPrivateKeyPem = undefined;
      this.manifestPrivateKeySource = undefined;
      this.manifestPrivateKeyResolveFailure = keyResolved.reason;
    }
    this.downloadHostAllowlist =
      this.config.get<string>('ota.downloadHostAllowlist') ?? 'localhost,127.0.0.1';
    const secrets = resolveSecretsAtRestKey({
      secretsAtRestKey: this.config.get<string>('SECRETS_AT_REST_KEY'),
      jwtSecret: this.config.get<string>('JWT_SECRET'),
      nodeEnv: this.config.get<string>('NODE_ENV'),
    });
    this.secretsAtRestKey = secrets.key;
    this.secretsAtRestSource = secrets.source;
  }

  onModuleInit(): void {
    this.logger.log(
      `OTA service listo; timeout remoto=${this.remoteConfirmTimeoutMs}ms; watchdogIntervalHint=${this.confirmWatchdogIntervalMs}ms; manifestKey=${this.manifestPrivateKeySource ?? 'none'}; secretsAtRest=${this.secretsAtRestSource}`,
    );
  }

  /** Intervalo configurado — usado por OtaConfirmationWatchdog (T047). */
  getConfirmWatchdogIntervalMs(): number {
    return this.confirmWatchdogIntervalMs;
  }

  getRemoteConfirmTimeoutMs(): number {
    return this.remoteConfirmTimeoutMs;
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Upload
  // ──────────────────────────────────────────────────────────────────────────────

  /**
   * Guarda un binario de firmware en disco y crea el registro en BD.
   *
   * Flujo:
   *   1. Validar que la versión no exista.
   *   2. Calcular SHA256 del buffer recibido (ya en memoria vía multer).
   *   3. Crear registro en BD (obtener id).
   *   4. Escribir archivo en {storagePath}/{id}.bin.
   *
   * Si el paso 4 falla, el registro en BD se elimina (rollback manual).
   */
  async upload(
    file: Express.Multer.File,
    dto: UploadFirmwareDto,
    createdBy?: string,
  ) {
    const existing = await this.prisma.firmwareRelease.findUnique({
      where: { version: dto.version },
    });
    if (existing) {
      throw new ConflictException(`La versión "${dto.version}" ya existe en el sistema`);
    }

    // SHA256 del binario recibido
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');

    await mkdir(this.storagePath, { recursive: true });

    const release = await this.prisma.firmwareRelease.create({
      data: {
        version:    dto.version,
        versionInt: dto.versionInt,
        description: dto.description,
        gitCommit:  dto.gitCommit,
        filePath:   '',            // se actualiza tras escribir el archivo
        fileSize:   file.size,
        sha256,
        createdBy,
        buildDate:  new Date(),
      },
    });

    const filename = `${release.id}.bin`;
    const fullPath = join(this.storagePath, filename);

    try {
      await writeFile(fullPath, file.buffer);
    } catch (err) {
      // Rollback: eliminar el registro de BD si la escritura falla
      await this.prisma.firmwareRelease.delete({ where: { id: release.id } }).catch(() => {});
      this.logger.error(`Error escribiendo firmware ${release.id}: ${err}`);
      throw new BadRequestException('No se pudo almacenar el archivo de firmware');
    }

    // Actualizar filePath con el nombre del archivo (sin ruta absoluta)
    await this.prisma.firmwareRelease.update({
      where: { id: release.id },
      data: { filePath: filename },
    });

    this.logger.log(
      `Firmware v${dto.version} (id: ${release.id}) subido — ${file.size} bytes sha256: ${sha256.slice(0, 12)}...`,
    );

    return {
      id: release.id,
      version: release.version,
      versionInt: release.versionInt,
      sha256,
      sizeBytes: file.size,
      description: dto.description,
      createdAt: release.createdAt,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Consultas
  // ──────────────────────────────────────────────────────────────────────────────

  findAll() {
    return this.prisma.firmwareRelease.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, version: true, versionInt: true, description: true,
        sha256: true, fileSize: true, isStable: true, isDeprecated: true,
        gitCommit: true, buildDate: true, targetBoard: true, createdAt: true, createdBy: true,
        _count: { select: { deployments: true } },
      },
    });
  }

  async findOne(id: string) {
    const release = await this.prisma.firmwareRelease.findUnique({
      where: { id },
      select: {
        id: true, version: true, versionInt: true, description: true,
        sha256: true, fileSize: true, isStable: true, isDeprecated: true,
        gitCommit: true, buildDate: true, targetBoard: true, createdAt: true, createdBy: true,
        _count: { select: { deployments: true } },
      },
    });
    if (!release) throw new NotFoundException(`Firmware ${id} no encontrado`);
    return release;
  }

  async deleteRelease(id: string) {
    const release = await this.prisma.firmwareRelease.findUnique({
      where: { id },
      select: { id: true, version: true, filePath: true, _count: { select: { deployments: true } } },
    });
    if (!release) throw new NotFoundException(`Firmware ${id} no encontrado`);

    // No permitir eliminar si tiene despliegues activos o pendientes
    const activeDeploys = await this.prisma.otaDeployment.count({
      where: { firmwareId: id, status: { in: ['PENDING', 'DOWNLOADING', 'VERIFYING', 'APPLYING'] } },
    });
    if (activeDeploys > 0) {
      throw new BadRequestException(
        `No se puede eliminar: hay ${activeDeploys} despliegue(s) activo(s) para este firmware`,
      );
    }

    await this.prisma.firmwareRelease.delete({ where: { id } });

    // Eliminar archivo de disco (best-effort)
    if (release.filePath) {
      const fullPath = join(this.storagePath, release.filePath);
      await unlink(fullPath).catch((err) => {
        this.logger.warn(
          `No se pudo eliminar el archivo ${fullPath}: ${err instanceof Error ? err.message : err}`,
        );
      });
    }

    this.logger.log(`Firmware v${release.version} (id: ${id}) eliminado`);
    return { id, version: release.version, deleted: true };
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Deploy (T052: create sin MQTT + publish at-least-once)
  // ──────────────────────────────────────────────────────────────────────────────

  /**
   * Deploy unitario: crea material + publica MQTT.
   * Rollout canary usa createDeploymentForDevice + publishDeployTrigger por separado.
   */
  async deploy(firmwareId: string, deviceId: string, _actorId?: string) {
    const created = await this.createDeploymentForDevice({
      firmwareId,
      deviceId,
    });
    if (created.kind === 'gate_skipped') {
      return {
        deploymentId: created.deploymentId,
        updateId: created.updateId,
        firmwareVersion: created.firmwareVersion,
        deviceId: created.deviceId,
        status: created.status,
        detail: created.detail,
      };
    }
    await this.publishDeployTrigger(created.deploymentId);
    return {
      deploymentId: created.deploymentId,
      updateId: created.updateId,
      firmwareVersion: created.firmwareVersion,
      deviceId: created.deviceId,
      status: created.status,
      tokenExpiresAt: created.tokenExpiresAt,
      deployedAt: created.deployedAt,
      expiresAt: created.expiresAt,
    };
  }

  /**
   * Una sola tx: lock rollout → SKIP LOCKED PENDING → create deployment sellado
   * + membership CLAIMED/SKIPPED con deploymentId. 0 huérfanos post-commit.
   * Idempotente si membership ya tiene deploymentId (unique).
   */
  async claimNextMembershipAtomic(rolloutId: string): Promise<
    | null
    | {
        kind: 'gate_skipped';
        membershipId: string;
        deploymentId: string;
        updateId: string;
        deviceId: string;
        detail: string;
      }
    | {
        kind: 'ready';
        membershipId: string;
        deploymentId: string;
        updateId: string;
        deviceId: string;
        claimId: string;
      }
  > {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          status: string;
          current_wave: string;
          max_in_flight: number;
          firmware_id: string;
        }>
      >`SELECT status, current_wave, max_in_flight, firmware_id
        FROM ota_rollouts WHERE id = ${rolloutId} FOR UPDATE`;

      if (locked.length === 0) {
        return null;
      }
      const rollout = locked[0];
      if (rollout.status !== OtaRolloutStatus.RUNNING) {
        return null;
      }

      const members = await tx.otaRolloutMembership.findMany({
        where: { rolloutId, excluded: false },
        select: {
          dispatchState: true,
          deployment: { select: { status: true } },
        },
      });
      const inFlight = members.filter((r) =>
        membershipOccupiesInFlightSlot({
          dispatchState: r.dispatchState,
          deployStatus: r.deployment?.status ?? null,
        }),
      ).length;
      if (inFlight >= rollout.max_in_flight) {
        return null;
      }

      const rows = await tx.$queryRaw<
        Array<{ id: string; device_id: string }>
      >`SELECT id, device_id FROM ota_rollout_memberships
        WHERE rollout_id = ${rolloutId}
          AND wave = ${rollout.current_wave}::"OtaRolloutWave"
          AND excluded = false
          AND dispatch_state = 'PENDING'::"OtaDispatchState"
        ORDER BY ordinal ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED`;

      if (rows.length === 0) {
        return null;
      }

      const membershipId = rows[0].id;
      const deviceId = rows[0].device_id;
      const claimId = randomUUID();
      const now = new Date();
      const leaseUntil = new Date(now.getTime() + OTA_DISPATCH_CLAIM_LEASE_MS);

      const existing = await tx.otaRolloutMembership.findUnique({
        where: { id: membershipId },
        select: {
          deploymentId: true,
          claimId: true,
          deployment: {
            select: {
              id: true,
              updateId: true,
              status: true,
              detail: true,
            },
          },
        },
      });

      if (existing?.deploymentId && existing.deployment) {
        const d = existing.deployment;
        if (d.status === OtaDeployStatus.GATE_SKIPPED) {
          return {
            kind: 'gate_skipped' as const,
            membershipId,
            deploymentId: d.id,
            updateId: d.updateId,
            deviceId,
            detail: d.detail ?? 'gate_skipped',
          };
        }
        return {
          kind: 'ready' as const,
          membershipId,
          deploymentId: d.id,
          updateId: d.updateId,
          deviceId,
          claimId: existing.claimId ?? claimId,
        };
      }

      const created = await this.createDeploymentForDeviceWithClient(tx, {
        firmwareId: rollout.firmware_id,
        deviceId,
        rolloutId,
      });

      if (created.kind === 'gate_skipped') {
        await tx.otaRolloutMembership.update({
          where: { id: membershipId },
          data: {
            deploymentId: created.deploymentId,
            dispatchState: OtaDispatchState.SKIPPED,
            claimId: null,
            claimedAt: null,
            claimLeaseUntil: null,
          },
        });
        return {
          kind: 'gate_skipped' as const,
          membershipId,
          deploymentId: created.deploymentId,
          updateId: created.updateId,
          deviceId,
          detail: created.detail,
        };
      }

      await tx.otaRolloutMembership.update({
        where: { id: membershipId },
        data: {
          deploymentId: created.deploymentId,
          dispatchState: OtaDispatchState.CLAIMED,
          claimId,
          claimedAt: now,
          claimLeaseUntil: leaseUntil,
        },
      });

      return {
        kind: 'ready' as const,
        membershipId,
        deploymentId: created.deploymentId,
        updateId: created.updateId,
        deviceId,
        claimId,
      };
    });
  }

  /**
   * Path unitario (sin membership). Rollout usa `claimNextMembershipAtomic`.
   */
  async createDeploymentForDevice(opts: {
    firmwareId: string;
    deviceId: string;
    rolloutId?: string;
  }): Promise<CreateDeploymentForDeviceResult> {
    return this.createDeploymentForDeviceWithClient(this.prisma, opts);
  }

  /** @deprecated usar claimNextMembershipAtomic — conservado para tests de enlace. */
  async createAndClaimMembershipAtomic(opts: {
    rolloutId: string;
    membershipId: string;
    deviceId: string;
    firmwareId: string;
    claimId: string;
    now?: Date;
  }): Promise<CreateDeploymentForDeviceResult & { claimId: string }> {
    const now = opts.now ?? new Date();
    const leaseUntil = new Date(now.getTime() + OTA_DISPATCH_CLAIM_LEASE_MS);

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.otaRolloutMembership.findUnique({
        where: { id: opts.membershipId },
        select: {
          id: true,
          deploymentId: true,
          dispatchState: true,
          claimId: true,
          deployment: {
            select: {
              id: true,
              updateId: true,
              status: true,
              detail: true,
              tokenExpiresAt: true,
              deployedAt: true,
              manifestExpiresAt: true,
              firmware: { select: { version: true } },
            },
          },
        },
      });
      if (!existing) {
        throw new NotFoundException('membership_not_found');
      }

      if (existing.deploymentId && existing.deployment) {
        const d = existing.deployment;
        if (d.status === OtaDeployStatus.GATE_SKIPPED) {
          return {
            kind: 'gate_skipped' as const,
            deploymentId: d.id,
            updateId: d.updateId,
            firmwareVersion: d.firmware.version,
            deviceId: opts.deviceId,
            detail: d.detail ?? 'gate_skipped',
            status: OTA_STATUS_GATE_SKIPPED,
            claimId: existing.claimId ?? opts.claimId,
          };
        }
        return {
          kind: 'ready' as const,
          deploymentId: d.id,
          updateId: d.updateId,
          firmwareVersion: d.firmware.version,
          deviceId: opts.deviceId,
          status: d.status,
          tokenExpiresAt: d.tokenExpiresAt,
          deployedAt: d.deployedAt,
          expiresAt: d.manifestExpiresAt
            ? d.manifestExpiresAt.toISOString()
            : '',
          claimId: existing.claimId ?? opts.claimId,
        };
      }

      const created = await this.createDeploymentForDeviceWithClient(tx, {
        firmwareId: opts.firmwareId,
        deviceId: opts.deviceId,
        rolloutId: opts.rolloutId,
      });

      if (created.kind === 'gate_skipped') {
        await tx.otaRolloutMembership.update({
          where: { id: opts.membershipId },
          data: {
            deploymentId: created.deploymentId,
            dispatchState: OtaDispatchState.SKIPPED,
            claimId: null,
            claimedAt: null,
            claimLeaseUntil: null,
          },
        });
        return { ...created, claimId: opts.claimId };
      }

      await tx.otaRolloutMembership.update({
        where: { id: opts.membershipId },
        data: {
          deploymentId: created.deploymentId,
          dispatchState: OtaDispatchState.CLAIMED,
          claimId: opts.claimId,
          claimedAt: now,
          claimLeaseUntil: leaseUntil,
        },
      });

      return { ...created, claimId: opts.claimId };
    });
  }

  private async createDeploymentForDeviceWithClient(
    db: Prisma.TransactionClient | PrismaService,
    opts: {
      firmwareId: string;
      deviceId: string;
      rolloutId?: string;
    },
  ): Promise<CreateDeploymentForDeviceResult> {
    if (!this.manifestPrivateKeyPem?.trim()) {
      throw new ServiceUnavailableException(
        manifestPrivateKeyConfigMessage(this.manifestPrivateKeyResolveFailure),
      );
    }

    const { firmwareId, deviceId, rolloutId } = opts;

    const firmware = await db.firmwareRelease.findUnique({
      where: { id: firmwareId },
      select: {
        id: true,
        version: true,
        versionInt: true,
        sha256: true,
        fileSize: true,
        targetBoard: true,
      },
    });
    if (!firmware) throw new NotFoundException(`Firmware ${firmwareId} no encontrado`);

    const device = await db.device.findUnique({
      where: { deviceId },
      select: {
        deviceId: true,
        isAllowed: true,
        otaEligibility: true,
        otaEligibilityReasons: true,
        otaEligibilityReceivedAt: true,
      },
    });
    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);
    if (!device.isAllowed) {
      throw new BadRequestException('El dispositivo debe estar aprobado para recibir OTA');
    }

    const now = new Date();
    const reasonsRaw = device.otaEligibilityReasons;
    const reasons = Array.isArray(reasonsRaw)
      ? (reasonsRaw as unknown[]).filter((r): r is string => typeof r === 'string')
      : null;
    const gate = evaluateOtaEligibilityGate(
      {
        otaEligibility:
          device.otaEligibility === 'idle' ||
          device.otaEligibility === 'active' ||
          device.otaEligibility === 'unknown'
            ? (device.otaEligibility as OtaEligibilityValue)
            : null,
        otaEligibilityReasons: reasons,
        otaEligibilityReceivedAt: device.otaEligibilityReceivedAt,
      },
      now,
    );

    if (!gate.allow) {
      const unredeemableTokenHash = randomBytes(32).toString('hex');
      const deployment = await db.otaDeployment.create({
        data: {
          firmwareId,
          deviceId,
          downloadTokenHash: unredeemableTokenHash,
          tokenExpiresAt: now,
          status: OtaDeployStatus.GATE_SKIPPED,
          detail: gate.detail,
          completedAt: now,
          ...(rolloutId ? { rolloutId } : {}),
        },
        select: {
          id: true,
          updateId: true,
          status: true,
          detail: true,
        },
      });

      this.logger.log(
        `OTA deploy GATE_SKIPPED — device="${deviceId}" updateId="${deployment.updateId}" detail="${gate.detail}"`,
      );

      return {
        kind: 'gate_skipped',
        deploymentId: deployment.id,
        updateId: deployment.updateId,
        firmwareVersion: firmware.version,
        deviceId,
        detail: gate.detail ?? 'gate_skipped',
        status: OTA_STATUS_GATE_SKIPPED,
      };
    }

    const plainToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(plainToken).digest('hex');
    const deadlines = computeOtaDownloadDeadlines({
      now,
      manifestWindowMinutes: this.manifestWindowMinutes,
      tokenExpiryMinutes: this.tokenExpiryMinutes,
    });
    const { issuedAt, manifestExpiresAt: expiresAt, tokenExpiresAt } = deadlines;

    // create sin sealed primero para tener deployment.id como AAD del seal
    const deployment = await db.otaDeployment.create({
      data: {
        firmwareId,
        deviceId,
        downloadTokenHash: tokenHash,
        tokenExpiresAt,
        status: OtaDeployStatus.PENDING,
        manifestExpiresAt: expiresAt,
        ...(rolloutId ? { rolloutId } : {}),
      },
      select: { id: true, updateId: true, deployedAt: true, tokenExpiresAt: true },
    });

    const sha256 = firmware.sha256.toLowerCase();
    const artifactRef = artifactRefFromSha256(sha256);
    if (!assertArtifactRefMatchesSha256(artifactRef, sha256)) {
      throw new BadRequestException('artifactRef inconsistente con sha256');
    }

    const fields: OtaManifestFields = {
      schemaVersion: 1,
      keyId: this.manifestKeyId,
      target: firmware.targetBoard,
      channel: this.manifestChannel,
      version: firmware.version,
      versionInt: firmware.versionInt,
      updateId: deployment.updateId,
      deviceId,
      artifactRef,
      sizeBytes: firmware.fileSize,
      sha256,
      issuedAt: toManifestTimestamp(issuedAt),
      expiresAt: toManifestTimestamp(expiresAt),
    };

    let signature: string;
    try {
      const signed = signOtaManifest(fields, this.manifestPrivateKeyPem!);
      signature = signed.signature;
      const pubPem = createPublicKey(this.manifestPrivateKeyPem!)
        .export({ type: 'spki', format: 'pem' })
        .toString();
      if (!verifyOtaManifest(fields, signature, pubPem)) {
        throw new Error('signature self-verify failed');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'sign failed';
      this.logger.error(`OTA manifest sign failed: ${message}`);
      await db.otaDeployment.update({
        where: { id: deployment.id },
        data: {
          status: OtaDeployStatus.FAILED,
          detail: 'manifest_sign_failed',
          completedAt: new Date(),
        },
      });
      throw new ServiceUnavailableException('No se pudo firmar el manifest OTA');
    }

    const downloadUrl = `${this.baseUrl}/ota/download/${plainToken}`;
    const requireHttps = process.env.NODE_ENV === 'production';
    if (
      !isDownloadHostAllowed(downloadUrl, this.downloadHostAllowlist, {
        requireHttps,
      })
    ) {
      await db.otaDeployment.update({
        where: { id: deployment.id },
        data: {
          status: OtaDeployStatus.FAILED,
          detail: 'download_host_not_allowed',
          completedAt: new Date(),
        },
      });
      throw new BadRequestException(
        'OTA_BASE_URL host no está en OTA_DOWNLOAD_HOST_ALLOWLIST',
      );
    }

    const plain: OtaTriggerPayloadPlain = {
      ...fields,
      signature,
      url: downloadUrl,
    };
    const sealed = sealSecret(
      JSON.stringify(plain),
      this.secretsAtRestKey,
      deployment.id,
    );

    await db.otaDeployment.update({
      where: { id: deployment.id },
      data: {
        triggerPayloadSealed: sealed,
        manifestExpiresAt: expiresAt,
      },
    });

    this.logger.log(
      `OTA deployment ready (sealed, sin MQTT) — firmware v${firmware.version} → device="${deviceId}" updateId="${deployment.updateId}" keyId="${fields.keyId}"`,
    );

    return {
      kind: 'ready',
      deploymentId: deployment.id,
      updateId: deployment.updateId,
      firmwareVersion: firmware.version,
      deviceId,
      status: OtaDeployStatus.PENDING,
      tokenExpiresAt: deployment.tokenExpiresAt,
      deployedAt: deployment.deployedAt,
      expiresAt: fields.expiresAt,
    };
  }

  /**
   * Publica el trigger MQTT del deployment existente (unseal → mismo payload).
   * At-least-once: MAY re-publicar; NEVER rota token/manifest.
   * Si manifestExpiresAt venció → no publica; marca FAILED (recovery/BLOCKED).
   */
  async publishDeployTrigger(deploymentId: string): Promise<{
    deviceId: string;
    updateId: string;
    topic: string;
  }> {
    const deployment = await this.prisma.otaDeployment.findUnique({
      where: { id: deploymentId },
      select: {
        id: true,
        deviceId: true,
        updateId: true,
        status: true,
        triggerPayloadSealed: true,
        manifestExpiresAt: true,
        rolloutId: true,
      },
    });
    if (!deployment) {
      throw new NotFoundException(`Deployment ${deploymentId} no encontrado`);
    }
    if (deployment.status === OtaDeployStatus.GATE_SKIPPED) {
      throw new BadRequestException('gate_skipped_has_no_trigger');
    }
    if (
      !deployment.triggerPayloadSealed ||
      !isSealedSecretBlob(deployment.triggerPayloadSealed)
    ) {
      this.logger.error(
        `OTA trigger material unavailable — deploymentId="${deployment.id}" reason=missing`,
      );
      throw new ServiceUnavailableException('trigger_unavailable');
    }

    if (
      deployment.manifestExpiresAt &&
      deployment.manifestExpiresAt.getTime() <= Date.now()
    ) {
      await this.markManifestExpired(deployment.id, deployment.updateId);
      throw new ManifestExpiredError();
    }

    let plainJson: string;
    try {
      plainJson = unsealSecret(
        deployment.triggerPayloadSealed,
        this.secretsAtRestKey,
        deployment.id,
      );
    } catch (err: unknown) {
      // Fail-closed: nunca loguear sealed, plaintext ni detalle crypto.
      const reason =
        err instanceof SealedSecretError ? 'auth_fail' : 'material_fail';
      this.logger.error(
        `OTA trigger material unavailable — deploymentId="${deployment.id}" reason=${reason}`,
      );
      throw new ServiceUnavailableException('trigger_unavailable');
    }

    const plain = parseOtaTriggerPayloadPlain(plainJson);
    if (isManifestExpired(plain.expiresAt)) {
      await this.markManifestExpired(deployment.id, deployment.updateId);
      throw new ManifestExpiredError();
    }

    const topic = `reactor/${deployment.deviceId}/ota/trigger`;
    this.mqtt.publish(topic, plainJson, { qos: 1 });

    this.logger.log(
      `OTA trigger published — device="${deployment.deviceId}" updateId="${deployment.updateId}"`,
    );

    return {
      deviceId: deployment.deviceId,
      updateId: deployment.updateId,
      topic,
    };
  }

  /** FAILED + detail manifest_expired; bridge recuperará BLOCKED si hay rollout. */
  private async markManifestExpired(
    deploymentId: string,
    updateId: string,
  ): Promise<void> {
    await this.prisma.otaDeployment.updateMany({
      where: {
        id: deploymentId,
        status: {
          in: [
            OtaDeployStatus.PENDING,
            OtaDeployStatus.DOWNLOADING,
            OtaDeployStatus.VERIFYING,
            OtaDeployStatus.APPLYING,
            OtaDeployStatus.PENDING_CONFIRMATION,
          ],
        },
      },
      data: {
        status: OtaDeployStatus.FAILED,
        detail: 'manifest_expired',
        completedAt: new Date(),
        rolloutBridgeAppliedAt: null,
      },
    });
    this.logger.warn(
      `OTA manifest expired — no publish updateId="${updateId}" deployment="${deploymentId}"`,
    );
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Download (autenticado por token)
  // ──────────────────────────────────────────────────────────────────────────────

  /**
   * Valida el token de descarga y devuelve el stream del archivo de firmware.
   *
   * El token se valida comparando su SHA256 con el almacenado en BD.
   * Multiple descargas con el mismo token son permitidas (retry tras corte).
   * El token expira en `tokenExpiresAt`.
   */
  async getDownloadStream(
    token: string,
  ): Promise<{ stream: ReadStream; filename: string; size: number; sha256: string }> {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const now = new Date();

    const deployment = await this.prisma.otaDeployment.findFirst({
      where: {
        downloadTokenHash: tokenHash,
        tokenExpiresAt: { gt: now },
      },
      include: {
        firmware: { select: { filePath: true, fileSize: true, sha256: true, version: true } },
      },
    });

    if (!deployment) {
      this.logger.warn(`Intento de descarga OTA con token inválido o expirado`);
      throw new UnauthorizedException('Token de descarga inválido o expirado');
    }

    const fullPath = join(this.storagePath, deployment.firmware.filePath);
    if (!existsSync(fullPath)) {
      this.logger.error(`Archivo OTA no encontrado en disco: ${fullPath}`);
      throw new NotFoundException('Archivo de firmware no disponible');
    }

    const filename = `firmware-${deployment.firmware.version}.bin`;

    this.logger.log(
      `Descarga OTA iniciada — ${filename} → device "${deployment.deviceId}" (updateId: ${deployment.updateId})`,
    );

    return {
      stream:   createReadStream(fullPath),
      filename,
      size:     deployment.firmware.fileSize,
      sha256:   deployment.firmware.sha256,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // OTA status (T047 — invocado solo desde OtaStatusCoordinator, misma tx)
  // ──────────────────────────────────────────────────────────────────────────────

  /**
   * Aplica transición de OtaDeployment dentro de la transacción del coordinador.
   * No escribe Device.status (lo hace DevicesService.applyOtaDeviceStatus).
   */
  async applyOtaStatus(
    tx: Prisma.TransactionClient,
    payload: OtaStatusPayload,
  ): Promise<OtaApplyStatusResult> {
    const { updateId, status, deviceId, detail } = payload;

    const deployment = await tx.otaDeployment.findUnique({
      where: { updateId },
      select: {
        id: true,
        status: true,
        firmwareId: true,
        deviceId: true,
        deployedAt: true,
        rolloutId: true,
      },
    });

    if (!deployment) {
      this.logger.warn(
        `OTA status recibido para updateId desconocido: "${updateId}" device="${deviceId}"`,
      );
      return { kind: 'unknown_update' };
    }

    if (deployment.deviceId !== deviceId) {
      this.logger.warn(
        `OTA status deviceId mismatch updateId="${updateId}" topic="${deviceId}" row="${deployment.deviceId}"`,
      );
      return { kind: 'noop', reason: 'noop' };
    }

    const mapped = resolveOtaDeployStatusUpdate(
      deployment.status,
      status,
      detail,
    );

    // Guarda: non-terminal atrasado sobre update ya terminal, o update viejo vs in-flight más nuevo
    const newerInFlight = await tx.otaDeployment.findFirst({
      where: {
        deviceId,
        deployedAt: { gt: deployment.deployedAt },
        status: {
          in: [
            OtaDeployStatus.PENDING,
            OtaDeployStatus.DOWNLOADING,
            OtaDeployStatus.VERIFYING,
            OtaDeployStatus.APPLYING,
            OtaDeployStatus.PENDING_CONFIRMATION,
          ],
        },
      },
      select: { id: true },
      orderBy: { deployedAt: 'desc' },
    });

    if (!mapped.ok) {
      this.logger.verbose(
        `OTA status "${status}" ignorado — deployment ${updateId} (${mapped.reason}) actual="${deployment.status}"`,
      );
      return { kind: 'noop', reason: mapped.reason };
    }

    if (!mapped.terminal && newerInFlight) {
      this.logger.verbose(
        `OTA status non-terminal obsoleto — updateId="${updateId}" hay in-flight más nuevo`,
      );
      return { kind: 'noop', reason: 'obsolete_non_terminal' };
    }

    const newStatus = mapped.next as OtaDeployStatus;

    await tx.otaDeployment.update({
      where: { id: deployment.id },
      data: {
        status: newStatus,
        detail: detail ?? null,
        completedAt: mapped.terminal ? new Date() : undefined,
        ...(newStatus === OtaDeployStatus.PENDING_CONFIRMATION && {
          pendingConfirmationAt: new Date(),
        }),
      },
    });

    this.logger.log(
      `OTA status actualizado — device="${deviceId}" updateId="${updateId}" status="${newStatus}"${detail ? ` detail="${detail}"` : ''}`,
    );

    return {
      kind: 'applied',
      deploymentId: deployment.id,
      firmwareId: deployment.firmwareId,
      previousStatus: deployment.status,
      newStatus,
      terminal: mapped.terminal,
      mapped: mapped.next,
      rolloutId: deployment.rolloutId,
    };
  }

  /**
   * Lista candidatos T025 (solo lectura). La mutación la hace el coordinador.
   */
  async findExpiredPendingConfirmations(
    now: Date = new Date(),
  ): Promise<
    Array<{
      id: string;
      updateId: string;
      deviceId: string;
      pendingConfirmationAt: Date | null;
    }>
  > {
    const pending = await this.prisma.otaDeployment.findMany({
      where: { status: OtaDeployStatus.PENDING_CONFIRMATION },
      select: {
        id: true,
        updateId: true,
        deviceId: true,
        pendingConfirmationAt: true,
      },
    });

    return pending.filter((row) =>
      isRemoteConfirmTimedOut(
        row.pendingConfirmationAt,
        now,
        this.remoteConfirmTimeoutMs,
      ),
    );
  }

  /** ¿Hay deployment no-terminal vigente? (reconcile sticky UPDATING). */
  async hasNonTerminalDeployment(
    tx: Prisma.TransactionClient,
    deviceId: string,
  ): Promise<boolean> {
    const row = await tx.otaDeployment.findFirst({
      where: {
        deviceId,
        status: {
          in: [
            OtaDeployStatus.PENDING,
            OtaDeployStatus.DOWNLOADING,
            OtaDeployStatus.VERIFYING,
            OtaDeployStatus.APPLYING,
            OtaDeployStatus.PENDING_CONFIRMATION,
          ],
        },
      },
      select: { id: true },
    });
    return row != null;
  }
}
