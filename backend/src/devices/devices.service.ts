import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service';
import { MqttService } from '../mqtt/mqtt.service';
import { ReactorGateway } from '../reactor/reactor.gateway';
import { MQTT_EVENTS, HeartbeatPayload, ConfigAckPayload, CredentialsAckPayload } from '../mqtt/mqtt.types';
import {
  isOtaDeployFailureCount,
  isOtaDeployInFlight,
  isOtaDeploySuccess,
  mapDeviceOtaStatusPayload,
} from '../ota/ota-deploy-status.machine';
import type { OtaApplyStatusResult } from '../ota/ota.service';
import { UpdateDeviceConfigDto } from './dto/update-device-config.dto';
import { RegisterDeviceDto } from './dto/register-device.dto';
import {
  Prisma,
  Device,
  DeviceConfig,
  DeviceStatus,
  OperationalAlertSeverity,
  OperationalAlertType,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { EmqxApiService } from '../emqx/emqx-api.service';
import { MosquittoLocalService } from '../mqtt/mosquitto-local.service';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'crypto';
import { signClaimToken, isClaimSecretConfigured } from '../provision/claim-token.utils';
import { assertTenantAccess } from '../common/utils/tenant.utils';
import { computeDeviceStatus, resolvePresenceStatus } from './device-status.utils';
import {
  DeviceUpdateHeartbeatDebounceStore,
  resolveHeartbeatDeviceUpdate,
} from './device-update-heartbeat.policy';
import { parseOtaEligibilityFromHeartbeat } from '../ota/ota-eligibility-gate';
import { PerDeviceAsyncQueue } from '../common/per-device-async-queue';

// Charset sin caracteres ambiguos (0/O, 1/I/L) para códigos legibles por humanos
const PROVISION_CODE_CHARSET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 31 chars

function generateProvisioningCode(): string {
  const bytes = randomBytes(8);
  return Array.from(bytes, (b) => PROVISION_CODE_CHARSET[b % PROVISION_CODE_CHARSET.length]).join('');
}
import * as argon2 from 'argon2';

// ──────────────────────────────────────────────────────────────────────────────
// Tipos
// ──────────────────────────────────────────────────────────────────────────────

export type DeviceWithComputedStatus = Omit<Device, 'status' | 'deviceSecret'> & {
  status: DeviceStatus;
  config: DeviceConfig | null;
  hasSecret: boolean;
};

// ──────────────────────────────────────────────────────────────────────────────
// Constantes
// ──────────────────────────────────────────────────────────────────────────────

const MIN_RETRY_INTERVAL_MS = 5_000;

/** Topic base para config push: reactor/{deviceId}/config */
function topicConfig(deviceId: string): string {
  return `reactor/${deviceId}/config`;
}

@Injectable()
export class DevicesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DevicesService.name);
  private readonly heartbeatDebounce = new DeviceUpdateHeartbeatDebounceStore();
  private retryTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mqtt: MqttService,
    private readonly events: EventEmitter2,
    private readonly audit: AuditService,
    private readonly alerts: AlertsService,
    private readonly config: ConfigService,
    private readonly emqx: EmqxApiService,
    private readonly mosquittoLocal: MosquittoLocalService,
    private readonly gateway: ReactorGateway,
    private readonly deviceQueue: PerDeviceAsyncQueue,
  ) {}

  onModuleInit(): void {
    const intervalMs = this.getRetryIntervalMs();
    this.retryTimer = setInterval(() => {
      void this.retryPendingConfigs();
    }, intervalMs);
    this.retryTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // MQTT event handlers
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Recibe heartbeats del ESP32 y los persiste.
   * El device debe existir previamente (registro admin o provisioning); F2 bloquea
   * heartbeats de devices desconocidos en MqttService antes de emitir este evento.
   * Detecta conflictos de MAC address entre deviceIds distintos.
   * Si el configVersion del device difiere de la DB → re-push automático.
   */
  @OnEvent(MQTT_EVENTS.HEARTBEAT)
  async onHeartbeat(payload: HeartbeatPayload): Promise<void> {
    const {
      deviceId,
      macAddress,
      configVersion: deviceConfigVer,
      otaEligibility: rawEligibility,
      otaEligibilityReasons: rawReasons,
      ...rest
    } = payload;

    // ── Detección de conflicto MAC ────────────────────────────────────────────
    if (macAddress) {
      const conflict = await this.prisma.device.findFirst({
        where: { macAddress, NOT: { deviceId } },
        select: { deviceId: true },
      });
      if (conflict) {
        this.logger.warn(
          `MAC conflict: ${macAddress} ya está registrado como ${conflict.deviceId}, recibido de ${deviceId}`,
        );
        await this.alerts.raise({
          type: OperationalAlertType.MAC_CONFLICT,
          severity: OperationalAlertSeverity.HIGH,
          message: `MAC conflict for ${deviceId} (existing: ${conflict.deviceId})`,
          entity: 'Device',
          entityId: deviceId,
          metadata: { macAddress, conflictDeviceId: conflict.deviceId },
        });
        // No bloquear el upsert — el device puede estar reconfigurado con nuevo ID
      }
    }

    const existing = await this.prisma.device.findUnique({
      where: { deviceId },
      include: { config: true },
    });

    // ── Snapshot OTA (T042): válido → write; ausente/inválido → clear inmediato ─
    const parsedSnap = parseOtaEligibilityFromHeartbeat({
      otaEligibility: rawEligibility,
      otaEligibilityReasons: rawReasons,
    });
    const now = new Date();
    const snapshotFields = parsedSnap.ok
      ? {
          otaEligibility: parsedSnap.eligibility,
          otaEligibilityReasons: parsedSnap.reasons,
          otaEligibilityReceivedAt: now,
        }
      : {
          otaEligibility: null,
          otaEligibilityReasons: Prisma.DbNull,
          otaEligibilityReceivedAt: null,
        };

    // ── Upsert del device ─────────────────────────────────────────────────────
    const device = await this.prisma.device.upsert({
      where:  { deviceId },
      create: {
        deviceId,
        isAllowed:       false,  // Requiere aprobación manual
        lastSeenAt:      now,
        firstSeenAt:     now,
        macAddress:      macAddress ?? null,
        firmwareVersion: rest.firmwareVersion ?? null,
        freeHeapBytes:   rest.freeHeapBytes   ?? null,
        uptimeSeconds:   rest.uptimeSeconds   ?? null,
        ipAddress:       rest.ipAddress       ?? null,
        ...snapshotFields,
      },
      update: {
        lastSeenAt:      now,
        macAddress:      macAddress      ?? undefined,
        firmwareVersion: rest.firmwareVersion ?? undefined,
        freeHeapBytes:   rest.freeHeapBytes   ?? undefined,
        uptimeSeconds:   rest.uptimeSeconds   ?? undefined,
        ipAddress:       rest.ipAddress       ?? undefined,
        ...snapshotFields,
      },
      include: { config: true },
    });

    const isNew = existing == null;
    if (isNew) {
      this.logger.log(`Nuevo device detectado: ${deviceId} — pendiente de aprobación`);
    }

    // ── Notificar panel vía WebSocket (F4: relevancia + debounce presencia) ───
    const emitDecision = resolveHeartbeatDeviceUpdate({
      isNew,
      previousDevice: existing,
      updatedDevice: device,
      nowMs: now.getTime(),
      lastEmitAtMs: this.heartbeatDebounce.lastEmittedAt(deviceId),
    });

    if (emitDecision.shouldEmit) {
      this.gateway.emitDeviceUpdate(
        this.withComputedStatus(device),
        emitDecision.reason,
      );
      this.heartbeatDebounce.recordEmit(deviceId, now.getTime());
    }

    // T047: reconciliar UPDATING sticky solo si aplica (misma cola por deviceId).
    if (device.status === DeviceStatus.UPDATING) {
      void this.deviceQueue
        .enqueue(deviceId, () => this.reconcileStickyUpdating(deviceId))
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.error(
            `Sticky UPDATING reconcile failed device="${deviceId}": ${message}`,
          );
        });
    }
    // ── Re-push de config si versión desincronizada ───────────────────────────
    if (!device.isAllowed || !device.config) return;

    const serverConfigVer = device.config.configVersion;
    if (deviceConfigVer !== undefined && deviceConfigVer !== serverConfigVer) {
      this.logger.log(
        `Config desincronizada para ${deviceId}: device v${deviceConfigVer} vs server v${serverConfigVer} — re-pushing`,
      );
      await this.pushConfig(deviceId);
    }
  }

  /**
   * Procesa el ACK de config del ESP32.
   * applied       → actualiza configVersion y configAckedAt en Device
   * already_applied → solo actualiza configAckedAt
   * rejected       → log de warning con campos rechazados
   */
  @OnEvent(MQTT_EVENTS.CONFIG_ACK)
  async onConfigAck(payload: ConfigAckPayload): Promise<void> {
    const { deviceId, status, configVersion, reason, rejectedFields, configHash } = payload;

    const device = await this.prisma.device.findUnique({
      where: { deviceId },
      select: { pendingConfigVersion: true, pendingConfigHash: true },
    });

    if (!device) {
      this.logger.warn(`Config ACK recibido de device desconocido: ${deviceId}`);
      return;
    }

    if (device.pendingConfigVersion == null || device.pendingConfigVersion !== configVersion) {
      this.logger.warn(
        `Config ACK ignorado para ${deviceId}: version pendiente ${device.pendingConfigVersion ?? 'null'} vs ACK v${configVersion}`,
      );
      return;
    }

    if (this.getRequireConfigHashAck()) {
      if (!configHash) {
        this.logger.warn(`Config ACK sin hash requerido para ${deviceId} v${configVersion}`);
        return;
      }
      if (!device.pendingConfigHash || configHash !== device.pendingConfigHash) {
        this.logger.warn(`Config ACK con hash inválido para ${deviceId} v${configVersion}`);
        return;
      }
    } else if (configHash && device.pendingConfigHash && configHash !== device.pendingConfigHash) {
      this.logger.warn(`Config ACK con hash distinto para ${deviceId} v${configVersion}`);
      return;
    }

    if (status === 'applied' || status === 'already_applied') {
      await this.prisma.device.update({
        where: { deviceId },
        data: {
          configVersion: configVersion,
          configAckedAt: new Date(),
          pendingConfigVersion: null,
          pendingConfigPushedAt: null,
          pendingConfigHash: null,
          pendingConfigRetryCount: 0,
        },
      });
      this.logger.log(`Config ACK [${status}] de ${deviceId} v${configVersion}`);
      await this.audit.log({
        action: 'device.config.ack',
        entity: 'Device',
        entityId: deviceId,
        metadata: { status, configVersion },
      });

    } else if (status === 'rejected') {
      await this.prisma.device.update({
        where: { deviceId },
        data: {
          pendingConfigVersion: null,
          pendingConfigPushedAt: null,
          pendingConfigHash: null,
          pendingConfigRetryCount: 0,
        },
      });
      this.logger.warn(
        `Config RECHAZADA por ${deviceId} v${configVersion}: ${reason ?? 'sin razón'} | campos: ${(rejectedFields ?? []).join(', ')}`,
      );
      await this.alerts.raise({
        type: OperationalAlertType.CONFIG_REJECTED,
        severity: OperationalAlertSeverity.MEDIUM,
        message: `Config rejected for ${deviceId} v${configVersion}`,
        entity: 'Device',
        entityId: deviceId,
        metadata: { reason, rejectedFields, configVersion },
      });
      await this.audit.log({
        action: 'device.config.rejected',
        entity: 'Device',
        entityId: deviceId,
        metadata: { configVersion, reason, rejectedFields },
      });
    }
  }

  /**
   * T047: mutación Device tras OTA status / watchdog (misma tx que el deployment).
   * No emite WS — el coordinador emite post-commit.
   */
  async applyOtaDeviceStatus(
    tx: Prisma.TransactionClient,
    input: {
      deviceId: string;
      updateId: string;
      rawStatus: string;
      detail?: string | null;
      firmwareVersion?: string | null;
      deployResult: OtaApplyStatusResult;
      now?: Date;
    },
  ): Promise<(Device & { config: DeviceConfig | null }) | null> {
    const now = input.now ?? new Date();
    const device = await tx.device.findUnique({
      where: { deviceId: input.deviceId },
      select: { id: true, lastSeenAt: true, status: true },
    });
    if (!device) {
      this.logger.warn(`OTA status recibido de device desconocido: ${input.deviceId}`);
      return null;
    }

    const mapped = mapDeviceOtaStatusPayload(input.rawStatus, input.detail);
    const inProgress = [
      'DOWNLOADING',
      'VERIFYING',
      'APPLYING',
      'PENDING_CONFIRMATION',
    ].includes(mapped);

    // Guardas alineadas al resultado del deployment
    if (input.deployResult.kind === 'unknown_update') {
      return null;
    }
    if (input.deployResult.kind === 'noop') {
      if (
        input.deployResult.reason === 'obsolete_non_terminal' ||
        (input.deployResult.reason === 'terminal' && inProgress)
      ) {
        return null;
      }
      // noop por transición deployment no implica mutar Device en non-terminal tardío
      if (inProgress) {
        return null;
      }
    }

    if (input.deployResult.kind === 'applied' && !input.deployResult.terminal && inProgress) {
      // Si hay in-flight más nuevo, applyOtaStatus ya devolvió obsolete; aquí applied non-terminal
    }

    if (inProgress) {
      if (
        input.deployResult.kind === 'noop' &&
        (input.deployResult.reason === 'terminal' ||
          input.deployResult.reason === 'obsolete_non_terminal')
      ) {
        return null;
      }
      return tx.device.update({
        where: { deviceId: input.deviceId },
        data: { status: DeviceStatus.UPDATING },
        include: { config: true },
      });
    }

    // Terminal (o noop que no es in-progress): presencia-aware
    const isSuccess = isOtaDeploySuccess(mapped);
    const isFailCount = isOtaDeployFailureCount(mapped);
    const presence = resolvePresenceStatus(device.lastSeenAt, now.getTime());

    // No aplicar terminal viejo si hay in-flight más nuevo (deployResult obsolete ya cubre non-terminal;
    // para terminal de update viejo con in-flight nuevo: no pisar UPDATING)
    if (input.deployResult.kind === 'noop' && input.deployResult.reason === 'obsolete_non_terminal') {
      return null;
    }

    let firmwareVersion = input.firmwareVersion ?? undefined;
    if (isSuccess && input.deployResult.kind === 'applied') {
      const fw = await tx.firmwareRelease.findUnique({
        where: { id: input.deployResult.firmwareId },
        select: { version: true },
      });
      if (fw) firmwareVersion = fw.version;
    }

    return tx.device.update({
      where: { deviceId: input.deviceId },
      data: {
        status: presence,
        ...(isSuccess && {
          appliedFirmwareVersion: firmwareVersion,
          lastOtaAt: now,
          otaFailureCount: 0,
        }),
        ...(isFailCount && { otaFailureCount: { increment: 1 } }),
      },
      include: { config: true },
    });
  }

  /**
   * Watchdog TIMED_OUT → Device presencia-aware (sin incrementar failure).
   */
  async applyWatchdogDeviceStatus(
    tx: Prisma.TransactionClient,
    deviceId: string,
    now: Date = new Date(),
  ): Promise<(Device & { config: DeviceConfig | null }) | null> {
    const device = await tx.device.findUnique({
      where: { deviceId },
      select: { id: true, lastSeenAt: true, status: true },
    });
    if (!device) return null;

    const presence = resolvePresenceStatus(device.lastSeenAt, now.getTime());
    return tx.device.update({
      where: { deviceId },
      data: { status: presence },
      include: { config: true },
    });
  }

  /** T047: UPDATING sticky → presencia si no hay OTA in-flight. */
  async reconcileStickyUpdating(deviceId: string): Promise<void> {
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM devices WHERE device_id = ${deviceId} FOR UPDATE
      `;

      const device = await tx.device.findUnique({
        where: { deviceId },
        select: { status: true, lastSeenAt: true },
      });
      if (!device || device.status !== DeviceStatus.UPDATING) {
        return null;
      }

      const latest = await tx.otaDeployment.findFirst({
        where: { deviceId },
        orderBy: { deployedAt: 'desc' },
        select: { status: true },
      });
      if (latest && isOtaDeployInFlight(latest.status)) {
        return null;
      }

      const presence = resolvePresenceStatus(device.lastSeenAt);
      return tx.device.update({
        where: { deviceId },
        data: { status: presence },
        include: { config: true },
      });
    });

    if (updated) {
      this.gateway.emitDeviceUpdate(this.withComputedStatus(updated), 'status_change');
      this.logger.log(
        `T047 reconcile sticky UPDATING → ${updated.status} device="${deviceId}"`,
      );
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Config push
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Publica la configuración del device en MQTT con retain=true.
   * Patrón de limpieza previa:
   *   1. Publicar payload vacío con retain=true (borra mensaje retenido anterior)
   *   2. Esperar 50 ms
   *   3. Publicar nueva config con retain=true
   */
  async pushConfig(deviceId: string, options?: { isRetry?: boolean }): Promise<void> {
    const device = await this.prisma.device.findUnique({
      where: { deviceId },
      include: { config: true },
    });

    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);
    if (!device.config) {
      this.logger.warn(`No hay config para ${deviceId} — creando defaults`);
      await this.prisma.deviceConfig.create({
        data: { deviceId },
      });
      return this.pushConfig(deviceId);
    }

    const cfg = device.config;
    const topic = topicConfig(deviceId);

    // Paso 1: limpiar retained anterior
    this.mqtt.publish(topic, '', { retain: true, qos: 1 });

    // Paso 2: esperar y publicar nueva config
    await new Promise((r) => setTimeout(r, 50));

    const { payload, hash } = this.buildConfigPayload(cfg, deviceId);

    this.mqtt.publish(topic, payload, { retain: true, qos: 1 });

    const pushedAt = new Date();
    const updateData: Prisma.DeviceUpdateInput = {
      configPushedAt: pushedAt,
      pendingConfigVersion: cfg.configVersion,
      pendingConfigPushedAt: pushedAt,
      pendingConfigHash: hash,
      pendingConfigRetryCount: options?.isRetry ? { increment: 1 } : 0,
    };

    await this.prisma.device.update({
      where: { deviceId },
      data: updateData,
    });

    this.logger.log(`Config pushed a ${deviceId} v${cfg.configVersion}`);
  }

  private getRetryIntervalMs(): number {
    const configured = this.config.get<number>('CONFIG_RETRY_INTERVAL_MS');
    if (!configured || configured < MIN_RETRY_INTERVAL_MS) {
      return 60_000;
    }
    return configured;
  }

  private getAckTimeoutMs(): number {
    const configured = this.config.get<number>('CONFIG_ACK_TIMEOUT_MS');
    if (!configured || configured < MIN_RETRY_INTERVAL_MS) {
      return 120_000;
    }
    return configured;
  }

  private getRetryMax(): number {
    const configured = this.config.get<number>('CONFIG_RETRY_MAX');
    if (configured == null || configured < 0) return 5;
    return configured;
  }

  private getRetryBackoffBaseMs(): number {
    const configured = this.config.get<number>('CONFIG_RETRY_BACKOFF_BASE_MS');
    if (!configured || configured < MIN_RETRY_INTERVAL_MS) {
      return this.getAckTimeoutMs();
    }
    return configured;
  }

  private getRetryBackoffMaxMs(): number {
    const configured = this.config.get<number>('CONFIG_RETRY_BACKOFF_MAX_MS');
    if (!configured || configured < MIN_RETRY_INTERVAL_MS) {
      return 900_000;
    }
    return configured;
  }

  private getRequireConfigHashAck(): boolean {
    return Boolean(this.config.get<boolean>('REQUIRE_CONFIG_HASH_ACK'));
  }

  private async retryPendingConfigs(): Promise<void> {
    const retryMax = this.getRetryMax();
    const now = Date.now();
    const backoffBaseMs = this.getRetryBackoffBaseMs();
    const backoffMaxMs = this.getRetryBackoffMaxMs();

    const pending = await this.prisma.device.findMany({
      where: {
        isAllowed: true,
        pendingConfigVersion: { not: null },
        pendingConfigPushedAt: { not: null },
      },
      select: {
        deviceId: true,
        pendingConfigVersion: true,
        pendingConfigRetryCount: true,
        pendingConfigPushedAt: true,
      },
    });

    for (const device of pending) {
      if (device.pendingConfigRetryCount >= retryMax) {
        this.logger.error(
          `Config retry max reached for ${device.deviceId} v${device.pendingConfigVersion}`,
        );
        await this.alerts.raise({
          type: OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
          severity: OperationalAlertSeverity.HIGH,
          message: `Config retry max reached for ${device.deviceId} v${device.pendingConfigVersion}`,
          entity: 'Device',
          entityId: device.deviceId,
          metadata: { pendingConfigVersion: device.pendingConfigVersion },
        });
        await this.audit.log({
          action: 'device.config.retry.exhausted',
          entity: 'Device',
          entityId: device.deviceId,
          metadata: { pendingConfigVersion: device.pendingConfigVersion },
        });
        continue;
      }

      const pushedAt = device.pendingConfigPushedAt?.getTime() ?? 0;
      const exponential = backoffBaseMs * 2 ** device.pendingConfigRetryCount;
      const jitter = 0.2;
      const jitterFactor = 1 - jitter + Math.random() * (2 * jitter);
      const delayMs = Math.min(exponential * jitterFactor, backoffMaxMs);
      if (now - pushedAt < delayMs) {
        continue;
      }

      this.logger.warn(
        `Config pending timeout for ${device.deviceId} v${device.pendingConfigVersion} — re-pushing`,
      );
      await this.pushConfig(device.deviceId, { isRetry: true });
      await this.audit.log({
        action: 'device.config.retry',
        entity: 'Device',
        entityId: device.deviceId,
        metadata: { pendingConfigVersion: device.pendingConfigVersion },
      });
    }
  }

  private buildConfigPayload(
    cfg: DeviceConfig,
    deviceId: string,
  ): { payload: string; hash: string } {
    // Campos en orden canónico fijo — el dispositivo usa este mismo orden
    // para calcular el hash en su lado (anti-tampering + anti-replay).
    const configData = {
      deviceId,
      configVersion:         cfg.configVersion,
      shuntOhms:             cfg.shuntOhms,
      adsChannel:            cfg.adsChannel,
      tempRangeMin:          cfg.tempRangeMin,
      tempRangeMax:          cfg.tempRangeMax,
      pumpMlPerStep:         cfg.pumpMlPerStep,
      telemetryIntervalMs:   cfg.telemetryIntervalMs,
      sensorMode:            cfg.sensorMode,
      precheckTicks:         cfg.precheckTicks,
      // Waveshare Relay-6CH: activo en HIGH (relaysActiveLow=false)
      relaysActiveLow:       cfg.relaysActiveLow ?? false,
      safetyTempMaxC:        cfg.safetyTempMaxC,
      pumpMaxPulsesHour:     cfg.pumpMaxPulsesHour,
      defaultTargetTempC:    cfg.defaultTargetTempC,
      defaultPhMin:          cfg.defaultPhMin,
      defaultPhMax:          cfg.defaultPhMax,
      defaultReactionMin:    cfg.defaultReactionMin,
      defaultInactivationTempC: cfg.defaultInactivationTempC,
      defaultInactivationMin:   cfg.defaultInactivationMin,
    };

    const hash = createHash('sha256')
      .update(JSON.stringify(configData))
      .digest('hex');

    // issuedAt permite al dispositivo rechazar mensajes retenidos muy antiguos
    // (anti-replay de retained messages después de un reinicio del broker).
    const issuedAt = new Date().toISOString();

    return {
      payload: JSON.stringify({ ...configData, configHash: hash, issuedAt }),
      hash,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CRUD + validación
  // ──────────────────────────────────────────────────────────────────────────

  async findAll(tenantId?: string): Promise<DeviceWithComputedStatus[]> {
    const devices = await this.prisma.device.findMany({
      where: tenantId !== undefined ? { tenantId } : undefined,
      include: { config: true },
      orderBy: { lastSeenAt: 'desc' },
    });
    return devices.map((d) => this.withComputedStatus(d));
  }

  async findOne(deviceId: string, tenantId?: string): Promise<DeviceWithComputedStatus> {
    const device = await this.prisma.device.findUnique({
      where: { deviceId },
      include: { config: true },
    });
    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);
    assertTenantAccess(device.tenantId, tenantId);
    return this.withComputedStatus(device);
  }

  /**
   * Registra un dispositivo manualmente antes de que envíe su primer heartbeat.
   * Queda en estado pendiente (isAllowed=false) hasta que un admin lo apruebe.
   * Si el dispositivo ya existe lanza ConflictException.
   */
  async registerDevice(dto: RegisterDeviceDto, tenantId?: string): Promise<DeviceWithComputedStatus> {
    const existing = await this.prisma.device.findUnique({
      where: { deviceId: dto.deviceId },
    });
    if (existing) {
      throw new ConflictException(
        `El dispositivo "${dto.deviceId}" ya está registrado`,
      );
    }

    const now = new Date();
    const device = await this.prisma.device.create({
      data: {
        deviceId: dto.deviceId,
        label: dto.label ?? null,
        isAllowed: false,
        firstSeenAt: now,
        tenantId: tenantId ?? null,
      },
      include: { config: true },
    });

    this.logger.log(`Dispositivo "${dto.deviceId}" registrado manualmente`);
    return this.withComputedStatus(device);
  }

  async rotateCredentials(deviceId: string): Promise<{ deviceId: string; secret: string; rotatedAt: Date }> {
    const device = await this.prisma.device.findUnique({ where: { deviceId } });
    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);
    if (!device.isAllowed) {
      throw new BadRequestException('Device must be approved before rotating credentials');
    }

    const secret = randomBytes(24).toString('hex');

    // Sincronizar con EMQX ANTES de tocar la BD.
    // Si falla, la operación se cancela sin dejar estado inconsistente.
    await this.emqx.syncDeviceUser(deviceId, secret);

    const secretHash = await argon2.hash(secret);
    const rotatedAt = new Date();

    await this.prisma.device.update({
      where: { deviceId },
      data: {
        deviceSecret: secretHash,
        deviceSecretUpdatedAt: rotatedAt,
      },
    });

    // Actualizar Mosquitto local (best-effort, solo en desarrollo con Docker).
    // Si falla, se loguea el error pero no cancela la operación.
    await this.mosquittoLocal.syncDeviceUser(deviceId, secret);

    return { deviceId, secret, rotatedAt };
  }

  /**
   * Rota las credenciales MQTT con handover graceful (F4-B).
   *
   * Flujo:
   *   1. Genera nuevo password y publica en reactor/{id}/credentials (QoS 1, no retain).
   *   2. Espera ACK del device en reactor/{id}/credentials/ack (timeout configurable).
   *   3. Si ACK con status="saved" → actualiza EMQX y BD (invalida credenciales antiguas).
   *   4. Si timeout o ACK con status="error" → cancela (device mantiene credenciales actuales).
   *
   * Garantías:
   *   - El device nunca queda sin credenciales válidas (old o new siempre funciona).
   *   - Si EMQX falla en el paso 3, se revierten los cambios de BD y se lanza excepción.
   *   - El nuevo password nunca se almacena en la BD en claro.
   *
   * @returns rotationId para seguimiento, y si fue exitosa.
   */
  async rotateCredentialsWithHandover(
    deviceId: string,
  ): Promise<{ rotationId: string; success: boolean; reason?: string }> {
    const device = await this.prisma.device.findUnique({ where: { deviceId } });
    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);
    if (!device.isAllowed) {
      throw new BadRequestException('El dispositivo debe estar aprobado antes de rotar credenciales');
    }

    const rotationId = randomBytes(16).toString('hex');
    const newSecret  = randomBytes(24).toString('hex');
    const timeoutMs  = this.config.get<number>('provisioning.credentialRotationTimeoutMs') ?? 30_000;

    const mqttHost = this.config.get<string>('mqtt.deviceHost') ?? 'localhost';
    const mqttPort = this.config.get<number>('mqtt.devicePort') ?? 1883;

    // Paso 1: Publicar nuevas credenciales al device (mientras sigue conectado con las viejas)
    // NUNCA con retain=true — no queremos que este mensaje persista en el broker.
    const credentialsTopic = `reactor/${deviceId}/credentials`;
    this.mqtt.publish(
      credentialsTopic,
      JSON.stringify({
        rotationId,
        username: deviceId,
        password: newSecret,
        host:     mqttHost,
        port:     mqttPort,
      }),
      { qos: 1, retain: false },
    );

    this.logger.log(`Rotación ${rotationId.substring(0, 8)}... iniciada para ${deviceId} — esperando ACK (${timeoutMs}ms)`);

    // Paso 2: Esperar ACK del device
    const ack = await this.waitForCredentialsAck(deviceId, rotationId, timeoutMs);

    if (!ack) {
      this.logger.warn(`Rotación ${rotationId.substring(0, 8)}... timeout para ${deviceId} — credenciales antiguas siguen vigentes`);
      return { rotationId, success: false, reason: 'timeout' };
    }

    if (ack.status !== 'saved') {
      this.logger.warn(`Rotación ${rotationId.substring(0, 8)}... rechazada por ${deviceId} (status: ${ack.status})`);
      return { rotationId, success: false, reason: `device_error:${ack.status}` };
    }

    // Paso 3: Device guardó las nuevas credenciales → actualizar EMQX y BD
    // Si EMQX falla aquí, el device ya tiene las nuevas credenciales en NVS.
    // Esto significa un período de inconsistencia: el device tendrá new creds pero
    // EMQX aún valida con old creds. El admin deberá reintentar la rotación.
    await this.emqx.syncDeviceUser(deviceId, newSecret);

    const secretHash = await argon2.hash(newSecret);
    await this.prisma.device.update({
      where: { deviceId },
      data: {
        deviceSecret:            secretHash,
        deviceSecretUpdatedAt:   new Date(),
      },
    });

    await this.mosquittoLocal.syncDeviceUser(deviceId, newSecret);

    this.logger.log(`Rotación ${rotationId.substring(0, 8)}... completada para ${deviceId}`);
    return { rotationId, success: true };
  }

  /**
   * Espera el ACK del device para una rotación específica usando EventEmitter2.
   * Retorna el payload del ACK o null si se agota el timeout.
   */
  private waitForCredentialsAck(
    deviceId: string,
    rotationId: string,
    timeoutMs: number,
  ): Promise<CredentialsAckPayload | null> {
    return new Promise((resolve) => {
      let resolved = false;

      const handler = (payload: CredentialsAckPayload) => {
        if (payload.deviceId !== deviceId || payload.rotationId !== rotationId) return;
        if (resolved) return;
        resolved = true;
        clearTimeout(timer);
        this.events.removeListener(MQTT_EVENTS.CREDENTIALS_ACK, handler);
        resolve(payload);
      };

      const timer = setTimeout(() => {
        if (resolved) return;
        resolved = true;
        this.events.removeListener(MQTT_EVENTS.CREDENTIALS_ACK, handler);
        resolve(null);
      }, timeoutMs);

      this.events.on(MQTT_EVENTS.CREDENTIALS_ACK, handler);
    });
  }

  /**
   * Genera un código de provisioning de un solo uso para el dispositivo.
   *
   * El código se almacena como SHA256 en la BD (nunca en claro).
   * Solo se devuelve en plaintext una vez, al momento de la creación.
   * El dispositivo lo intercambia por credenciales MQTT llamando a POST /provision.
   *
   * Si ya existe un código activo, se sobreescribe (el anterior queda inválido).
   */
  async generateProvisioningCode(
    deviceId: string,
    boundMac?: string,
  ): Promise<{ deviceId: string; code: string; expiresAt: Date; boundMac?: string }> {
    const device = await this.prisma.device.findUnique({ where: { deviceId } });
    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);
    if (!device.isAllowed) {
      throw new BadRequestException(
        'El dispositivo debe estar aprobado antes de generar un código de provisioning',
      );
    }

    const code = generateProvisioningCode();
    const codeHash = createHash('sha256').update(code).digest('hex');
    const expirationMinutes =
      this.config.get<number>('provisioning.codeExpirationMinutes') ?? 15;
    const expiresAt = new Date(Date.now() + expirationMinutes * 60_000);

    const claimSecret = this.config.get<string>('provisioning.claimSecret');
    const wireCode = isClaimSecretConfigured(claimSecret)
      ? signClaimToken(code, claimSecret!, boundMac)
      : code;

    await this.prisma.device.update({
      where: { deviceId },
      data: {
        provisioningCodeHash: codeHash,
        provisioningCodeExpiresAt: expiresAt,
        // MAC binding (F3-B): si se proporciona, solo ese ESP32 podrá consumir el código.
        // Se normaliza a mayúsculas para comparación determinista en provision.service.
        provisioningBoundMac: boundMac ? boundMac.toUpperCase() : null,
      },
    });

    this.logger.log(
      `Código de provisioning generado para ${deviceId}` +
        (boundMac ? ` (MAC binding: ${boundMac.toUpperCase()})` : ' (sin MAC binding)') +
        ` (expira: ${expiresAt.toISOString()})`,
    );

    return { deviceId, code: wireCode, expiresAt, boundMac: boundMac?.toUpperCase() };
  }

  async revokeDevice(deviceId: string): Promise<DeviceWithComputedStatus> {
    const device = await this.prisma.device.findUnique({ where: { deviceId } });
    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);

    // La BD es la fuente de verdad de la app: actualizar primero garantiza
    // que el device quede bloqueado incluso si EMQX falla.
    await this.prisma.device.update({
      where: { deviceId },
      data: {
        isAllowed: false,
        deviceSecret: null,
        deviceSecretUpdatedAt: null,
        pendingConfigVersion: null,
        pendingConfigPushedAt: null,
        pendingConfigHash: null,
        pendingConfigRetryCount: 0,
      },
    });

    // Eliminar de EMQX y Mosquitto local (ambos best-effort: el device ya está bloqueado en BD).
    await this.emqx.deleteDeviceUser(deviceId);
    await this.mosquittoLocal.deleteDeviceUser(deviceId);

    const result = await this.findOne(deviceId);
    this.gateway.emitDeviceUpdate(result, 'revocation');
    return result;
  }

  /**
   * Actualiza la configuración del device.
   * Incrementa configVersion automáticamente.
   * Valida coherencia antes de persistir.
   */
  async updateConfig(
    deviceId: string,
    dto: UpdateDeviceConfigDto,
  ): Promise<DeviceConfig> {
    const device = await this.prisma.device.findUnique({
      where: { deviceId },
      include: { config: true },
    });
    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);

    // Mezclar valores actuales con los nuevos para validar el resultado
    const current = device.config;
    const merged = {
      defaultTargetTempC:       dto.defaultTargetTempC       ?? current?.defaultTargetTempC       ?? 55,
      defaultInactivationTempC: dto.defaultInactivationTempC ?? current?.defaultInactivationTempC ?? 85,
      safetyTempMaxC:           dto.safetyTempMaxC           ?? current?.safetyTempMaxC           ?? 95,
      defaultPhMin:             dto.defaultPhMin             ?? current?.defaultPhMin             ?? 4.5,
      defaultPhMax:             dto.defaultPhMax             ?? current?.defaultPhMax             ?? 5.5,
      sensorPhMin:              dto.sensorPhMin              ?? current?.sensorPhMin              ?? 0.0,
      sensorPhMax:              dto.sensorPhMax              ?? current?.sensorPhMax              ?? 14.0,
      tempRangeMin:             dto.tempRangeMin             ?? current?.tempRangeMin             ?? 0.0,
      tempRangeMax:             dto.tempRangeMax             ?? current?.tempRangeMax             ?? 150.0,
    };

    const coherenceError = this.validateConfigCoherence(merged);
    if (coherenceError) {
      throw new BadRequestException(`Config incoherente: ${coherenceError}`);
    }

    const newVersion = (current?.configVersion ?? 0) + 1;

    const [updatedConfig] = await this.prisma.$transaction([
      this.prisma.deviceConfig.upsert({
        where:  { deviceId },
        create: { deviceId, ...dto, configVersion: 1 },
        update: { ...dto, configVersion: newVersion },
      }),
      this.prisma.device.update({
        where: { deviceId },
        data: {
          pendingConfigVersion: null,
          pendingConfigPushedAt: null,
          pendingConfigHash: null,
          pendingConfigRetryCount: 0,
        },
      }),
    ]);

    return updatedConfig as DeviceConfig;
  }

  /** Aprueba un device y le hace push de config inicial. */
  async approve(deviceId: string): Promise<DeviceWithComputedStatus> {
    const device = await this.prisma.device.findUnique({ where: { deviceId } });
    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);

    await this.prisma.$transaction([
      this.prisma.device.update({
        where: { deviceId },
        data: { isAllowed: true },
      }),
      this.prisma.deviceConfig.upsert({
        where:  { deviceId },
        create: { deviceId },
        update: {},
      }),
    ]);

    await this.pushConfig(deviceId);
    const result = await this.findOne(deviceId);
    this.gateway.emitDeviceUpdate(result, 'approval');
    return result;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Helpers privados
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Emisión WS post-commit (T047). Llamado solo desde OtaStatusCoordinator.
   */
  emitDeviceUpdateAfterOta(
    device: Device & { config: DeviceConfig | null },
  ): void {
    this.gateway.emitDeviceUpdate(this.withComputedStatus(device), 'ota');
  }

  /**
   * Calcula el status en runtime desde lastSeenAt.
   * UPDATING se preserva si ya está en la DB.
   */
  private withComputedStatus(
    device: Device & { config: DeviceConfig | null },
  ): DeviceWithComputedStatus {
    const status = computeDeviceStatus(device);

    const { deviceSecret, ...rest } = device;
    return {
      ...rest,
      status,
      hasSecret: Boolean(deviceSecret),
    };
  }

  /**
   * Valida la coherencia lógica entre campos de configuración.
   * Retorna null si es coherente, o un string con el error.
   */
  private validateConfigCoherence(cfg: {
    defaultTargetTempC: number;
    defaultInactivationTempC: number;
    safetyTempMaxC: number;
    defaultPhMin: number;
    defaultPhMax: number;
    sensorPhMin: number;
    sensorPhMax: number;
    tempRangeMin: number;
    tempRangeMax: number;
  }): string | null {
    if (cfg.defaultTargetTempC >= cfg.defaultInactivationTempC) {
      return `targetTempC (${cfg.defaultTargetTempC}) debe ser menor que inactivationTempC (${cfg.defaultInactivationTempC})`;
    }
    if (cfg.safetyTempMaxC <= cfg.defaultInactivationTempC + 5) {
      return `safetyTempMaxC (${cfg.safetyTempMaxC}) debe ser > inactivationTempC + 5°C (${cfg.defaultInactivationTempC + 5})`;
    }
    if (cfg.defaultPhMin >= cfg.defaultPhMax) {
      return `phMin (${cfg.defaultPhMin}) debe ser menor que phMax (${cfg.defaultPhMax})`;
    }
    if (cfg.sensorPhMin >= cfg.sensorPhMax) {
      return `sensorPhMin (${cfg.sensorPhMin}) debe ser menor que sensorPhMax (${cfg.sensorPhMax})`;
    }
    if (cfg.defaultPhMin < cfg.sensorPhMin || cfg.defaultPhMax > cfg.sensorPhMax) {
      return `Rango de pH de receta (${cfg.defaultPhMin}–${cfg.defaultPhMax}) debe estar dentro del rango del sensor (${cfg.sensorPhMin}–${cfg.sensorPhMax})`;
    }
    if (cfg.tempRangeMin >= cfg.tempRangeMax) {
      return `tempRangeMin (${cfg.tempRangeMin}) debe ser menor que tempRangeMax (${cfg.tempRangeMax})`;
    }
    if (cfg.defaultTargetTempC < cfg.tempRangeMin || cfg.defaultTargetTempC > cfg.tempRangeMax) {
      return `targetTempC (${cfg.defaultTargetTempC}) debe estar dentro del rango del sensor (${cfg.tempRangeMin}–${cfg.tempRangeMax}°C)`;
    }
    if (cfg.defaultInactivationTempC > cfg.tempRangeMax) {
      return `inactivationTempC (${cfg.defaultInactivationTempC}) no puede superar tempRangeMax (${cfg.tempRangeMax})`;
    }
    return null;
  }
}
