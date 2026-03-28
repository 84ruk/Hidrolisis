import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service';
import { MqttService } from '../mqtt/mqtt.service';
import { ReactorGateway } from '../reactor/reactor.gateway';
import {
  MQTT_EVENTS,
  HeartbeatPayload,
  ConfigAckPayload,
} from '../mqtt/mqtt.types';
import { UpdateDeviceConfigDto } from './dto/update-device-config.dto';
import { Prisma, Device, DeviceConfig, DeviceStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';

// ──────────────────────────────────────────────────────────────────────────────
// Tipos
// ──────────────────────────────────────────────────────────────────────────────

export type DeviceWithComputedStatus = Omit<Device, 'status'> & {
  status: DeviceStatus;
  config: DeviceConfig | null;
};

// ──────────────────────────────────────────────────────────────────────────────
// Constantes
// ──────────────────────────────────────────────────────────────────────────────

const ONLINE_THRESHOLD_MS = 90_000;   // < 90 s → ONLINE
const STALE_THRESHOLD_MS = 300_000;  // < 5 min → STALE, else → OFFLINE
const MIN_RETRY_INTERVAL_MS = 5_000;

/** Topic base para config push: reactor/{deviceId}/config */
function topicConfig(deviceId: string): string {
  return `reactor/${deviceId}/config`;
}

@Injectable()
export class DevicesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DevicesService.name);
  private retryTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mqtt: MqttService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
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
   * Auto-registra el device si es la primera vez que se ve (isAllowed=false).
   * Detecta conflictos de MAC address entre deviceIds distintos.
   * Si el configVersion del device difiere de la DB → re-push automático.
   */
  @OnEvent(MQTT_EVENTS.HEARTBEAT)
  async onHeartbeat(payload: HeartbeatPayload): Promise<void> {
    const { deviceId, macAddress, configVersion: deviceConfigVer, ...rest } = payload;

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
        // No bloquear el upsert — el device puede estar reconfigurado con nuevo ID
      }
    }

    // ── Upsert del device ─────────────────────────────────────────────────────
    const now = new Date();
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
      },
      update: {
        lastSeenAt:      now,
        macAddress:      macAddress      ?? undefined,
        firmwareVersion: rest.firmwareVersion ?? undefined,
        freeHeapBytes:   rest.freeHeapBytes   ?? undefined,
        uptimeSeconds:   rest.uptimeSeconds   ?? undefined,
        ipAddress:       rest.ipAddress       ?? undefined,
      },
      include: { config: true },
    });

    const isNew = device.firstSeenAt.getTime() === now.getTime();
    if (isNew) {
      this.logger.log(`Nuevo device detectado: ${deviceId} — pendiente de aprobación`);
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
      await this.audit.log({
        action: 'device.config.rejected',
        entity: 'Device',
        entityId: deviceId,
        metadata: { configVersion, reason, rejectedFields },
      });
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
    const configData = {
      deviceId,
      configVersion: cfg.configVersion,
      shuntOhms: cfg.shuntOhms,
      adsChannel: cfg.adsChannel,
      tempRangeMin: cfg.tempRangeMin,
      tempRangeMax: cfg.tempRangeMax,
      pumpMlPerStep: cfg.pumpMlPerStep,
      telemetryIntervalMs: cfg.telemetryIntervalMs,
      safetyTempMaxC: cfg.safetyTempMaxC,
      pumpMaxPulsesHour: cfg.pumpMaxPulsesHour,
      defaultTargetTempC: cfg.defaultTargetTempC,
      defaultPhMin: cfg.defaultPhMin,
      defaultPhMax: cfg.defaultPhMax,
      defaultReactionMin: cfg.defaultReactionMin,
      defaultInactivationTempC: cfg.defaultInactivationTempC,
      defaultInactivationMin: cfg.defaultInactivationMin,
    };

    const hash = createHash('sha256')
      .update(JSON.stringify(configData))
      .digest('hex');

    return {
      payload: JSON.stringify({ ...configData, configHash: hash }),
      hash,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // CRUD + validación
  // ──────────────────────────────────────────────────────────────────────────

  async findAll(): Promise<DeviceWithComputedStatus[]> {
    const devices = await this.prisma.device.findMany({
      include: { config: true },
      orderBy: { lastSeenAt: 'desc' },
    });
    return devices.map((d) => this.withComputedStatus(d));
  }

  async findOne(deviceId: string): Promise<DeviceWithComputedStatus> {
    const device = await this.prisma.device.findUnique({
      where: { deviceId },
      include: { config: true },
    });
    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);
    return this.withComputedStatus(device);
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
      defaultTargetTempC:      dto.defaultTargetTempC      ?? current?.defaultTargetTempC      ?? 55,
      defaultInactivationTempC: dto.defaultInactivationTempC ?? current?.defaultInactivationTempC ?? 85,
      safetyTempMaxC:          dto.safetyTempMaxC          ?? current?.safetyTempMaxC          ?? 95,
      defaultPhMin:            dto.defaultPhMin            ?? current?.defaultPhMin            ?? 4.5,
      defaultPhMax:            dto.defaultPhMax            ?? current?.defaultPhMax            ?? 5.5,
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
    return this.findOne(deviceId);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Helpers privados
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Calcula el status en runtime desde lastSeenAt.
   * UPDATING se preserva si ya está en la DB.
   */
  private withComputedStatus(
    device: Device & { config: DeviceConfig | null },
  ): DeviceWithComputedStatus {
    let status: DeviceStatus;

    if (device.status === DeviceStatus.UPDATING) {
      status = DeviceStatus.UPDATING;
    } else if (!device.lastSeenAt) {
      status = DeviceStatus.OFFLINE;
    } else {
      const diffMs = Date.now() - device.lastSeenAt.getTime();
      if (diffMs < ONLINE_THRESHOLD_MS)      status = DeviceStatus.ONLINE;
      else if (diffMs < STALE_THRESHOLD_MS)  status = DeviceStatus.STALE;
      else                                   status = DeviceStatus.OFFLINE;
    }

    return { ...device, status };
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
    return null;
  }
}
