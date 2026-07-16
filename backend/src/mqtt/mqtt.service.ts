import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as mqtt from 'mqtt';
import { PrismaService } from '../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { OperationalAlertSeverity, OperationalAlertType } from '@prisma/client';
import {
  MQTT_EVENTS,
  TelemetryPayload,
  AlarmPayload,
  EventPayload,
  HeartbeatPayload,
  ConfigAckPayload,
  CredentialsAckPayload,
  CredentialsLifecycleInboundPayload,
  OtaStatusPayload,
} from './mqtt.types';
import {
  credentialsInboundKind,
  parseRotationId,
  isValidSavedStatus,
} from '../credential-lifecycle/credential-lifecycle.topics';

export interface PublishOptions {
  retain?: boolean;
  qos?: 0 | 1 | 2;
}

@Injectable()
export class MqttService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MqttService.name);
  private client!: mqtt.MqttClient;

  /** Rate limiting: guarda el timestamp del último mensaje procesado por key. */
  private readonly rateLimits = new Map<string, number>();

  /** Cache de allowlist para evitar hits constantes a DB. */
  private readonly deviceAllowCache = new Map<string, { allowed: boolean; hasSecret: boolean; checkedAt: number }>();
  private readonly deviceAllowTtlMs = 10_000;

  constructor(
    private readonly config: ConfigService,
    private readonly events: EventEmitter2,
    private readonly prisma: PrismaService,
    private readonly alerts: AlertsService,
  ) {}

  onModuleInit(): void {
    const brokerUrl = this.config.get<string>('mqtt.brokerUrl', 'mqtt://localhost:1883');
    const clientId  = this.config.get<string>('mqtt.clientId', 'reactor-backend');
    const username  = this.config.get<string | undefined>('mqtt.username');
    const password  = this.config.get<string | undefined>('mqtt.password');

    this.client = mqtt.connect(brokerUrl, {
      clientId,
      ...(username ? { username, password } : {}),
      clean: true,
      reconnectPeriod: 5_000,
    });

    this.client.on('connect', () => {
      this.logger.log(`Connected to MQTT broker: ${brokerUrl}`);
      this.subscribeAll();
    });

    this.client.on('message', (topic, payload) => {
      this.handleMessage(topic, payload).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Unhandled error processing MQTT message on topic "${topic}": ${msg}`);
      });
    });

    this.client.on('error', (err) => {
      this.logger.error(`MQTT error: ${err.message}`);
    });

    this.client.on('reconnect', () => {
      this.logger.warn('MQTT reconnecting...');
    });
  }

  onModuleDestroy(): void {
    this.client?.end();
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Publicación
  // ──────────────────────────────────────────────────────────────────────────────

  publish(topic: string, payload: string, options: PublishOptions = {}): void {
    this.client.publish(topic, payload, {
      retain: options.retain ?? false,
      qos:    options.qos    ?? 0,
    });
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Privados
  // ──────────────────────────────────────────────────────────────────────────────

  private subscribeAll(): void {
    // Proceso del reactor
    this.client.subscribe('reactor/+/telemetry', { qos: 0 });
    this.client.subscribe('reactor/+/alarm',     { qos: 1 });
    this.client.subscribe('reactor/+/event',     { qos: 1 });
    // Gestión de dispositivos
    this.client.subscribe('reactor/+/heartbeat',         { qos: 0 });
    this.client.subscribe('reactor/+/config/ack',        { qos: 1 });
    // Rotación de credenciales (F4-B legacy + F4 lifecycle)
    this.client.subscribe('reactor/+/credentials/ack',       { qos: 1 });
    this.client.subscribe('reactor/+/credentials/saved',     { qos: 1 });
    this.client.subscribe('reactor/+/credentials/connected', { qos: 1 });
    this.client.subscribe('reactor/+/credentials/finalized', { qos: 1 });
    // Status OTA del device (F6-A/B)
    this.client.subscribe('reactor/+/ota/status',        { qos: 1 });
  }

  /**
   * Extrae el deviceId del topic MQTT: reactor/{deviceId}/...
   * Es la fuente de verdad para el deviceId — no confiar únicamente en el payload.
   */
  private extractDeviceId(topic: string): string | null {
    const match = topic.match(/^reactor\/([^/]+)\//);
    return match?.[1] ?? null;
  }

  /**
   * Comprueba si una clave está dentro del intervalo mínimo permitido.
   * Evita procesar ráfagas de mensajes del mismo dispositivo.
   */
  private isRateLimited(key: string, minIntervalMs: number): boolean {
    const now  = Date.now();
    const last = this.rateLimits.get(key) ?? 0;
    if (now - last < minIntervalMs) return true;
    this.rateLimits.set(key, now);
    return false;
  }

  private async handleMessage(topic: string, rawPayload: Buffer): Promise<void> {
    const deviceId = this.extractDeviceId(topic);
    if (!deviceId) return;

    let data: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawPayload.toString());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this.logger.warn(`Invalid payload shape on topic ${topic}`);
        return;
      }
      data = parsed as Record<string, unknown>;
    } catch {
      this.logger.warn(`Invalid JSON on topic ${topic}`);
      return;
    }

    // Seguridad: si el payload incluye deviceId, debe coincidir con el del topic.
    // Descarte silencioso — no exponer información al posible atacante.
    if (data['deviceId'] && data['deviceId'] !== deviceId) {
      this.logger.warn(`deviceId mismatch on topic ${topic} — discarding`);
      return;
    }

    if (topic.endsWith('/telemetry')) {
      if (this.isRateLimited(`telemetry:${deviceId}`, 2_000)) return;
      if (!(await this.isDeviceAllowed(deviceId))) return;
      if (!this.isValidTelemetryPayload(data)) return;
      this.events.emit(MQTT_EVENTS.TELEMETRY, { deviceId, ...data } as TelemetryPayload);

    } else if (topic.endsWith('/alarm')) {
      if (!(await this.isDeviceAllowed(deviceId))) return;
      if (!this.isValidAlarmPayload(data)) return;
      this.events.emit(MQTT_EVENTS.ALARM, { deviceId, ...data } as AlarmPayload);

    } else if (topic.endsWith('/event')) {
      if (!(await this.isDeviceAllowed(deviceId))) return;
      if (!this.isValidEventPayload(data)) return;
      this.events.emit(MQTT_EVENTS.EVENT, { deviceId, ...data } as EventPayload);

    } else if (topic.endsWith('/heartbeat')) {
      if (this.isRateLimited(`heartbeat:${deviceId}`, 5_000)) return;
      if (!this.isValidHeartbeatPayload(data)) return;
      if (!(await this.isHeartbeatAllowed(deviceId))) return;
      this.events.emit(MQTT_EVENTS.HEARTBEAT, { deviceId, ...data } as HeartbeatPayload);

    } else if (topic.endsWith('/config/ack')) {
      if (!(await this.isDeviceAllowed(deviceId))) return;
      if (!this.isValidConfigAckPayload(data)) return;
      this.events.emit(MQTT_EVENTS.CONFIG_ACK, { deviceId, ...data } as ConfigAckPayload);

    } else if (topic.endsWith('/credentials/ack')) {
      if (!(await this.isDeviceAllowed(deviceId))) return;
      if (!this.isValidCredentialsAckPayload(data)) return;
      this.events.emit(MQTT_EVENTS.CREDENTIALS_ACK, { deviceId, ...data } as CredentialsAckPayload);

    } else if (credentialsInboundKind(topic)) {
      if (!(await this.isDeviceAllowed(deviceId))) return;
      const kind = credentialsInboundKind(topic)!;
      const rotationId = parseRotationId(data);
      if (!rotationId) {
        this.logger.warn(`Lifecycle ${kind} missing/invalid rotationId on ${topic}`);
        return;
      }
      // Identidad solo del topic — ignorar deviceId del JSON salvo mismatch check arriba.
      const inbound: CredentialsLifecycleInboundPayload = {
        deviceId,
        rotationId,
      };
      if (kind === 'saved') {
        const status = isValidSavedStatus(data);
        if (!status) {
          this.logger.warn(`Lifecycle saved invalid status on ${topic}`);
          return;
        }
        inbound.status = status;
        this.events.emit(MQTT_EVENTS.CREDENTIALS_SAVED, inbound);
      } else if (kind === 'connected') {
        this.events.emit(MQTT_EVENTS.CREDENTIALS_CONNECTED, inbound);
      } else {
        this.events.emit(MQTT_EVENTS.CREDENTIALS_FINALIZED, inbound);
      }

    } else if (topic.endsWith('/ota/status')) {
      if (!(await this.isDeviceAllowed(deviceId))) return;
      if (!this.isValidOtaStatusPayload(data)) return;
      this.events.emit(MQTT_EVENTS.OTA_STATUS, { deviceId, ...data } as OtaStatusPayload);
    }
  }

  private getRequireDeviceSecret(): boolean {
    return Boolean(this.config.get<boolean>('REQUIRE_DEVICE_SECRET'));
  }

  /**
   * Heartbeat allowlist (F2): el device debe existir y estar permitido.
   * No auto-registra devices desconocidos ni eleva alertas operativas por ruido.
   */
  private async isHeartbeatAllowed(deviceId: string): Promise<boolean> {
    try {
      const device = await this.prisma.device.findUnique({
        where: { deviceId },
        select: { isAllowed: true, deviceSecret: true },
      });

      if (!device) {
        this.logger.warn(
          `Heartbeat from unknown device ${deviceId} ignored — device must be pre-registered`,
        );
        return false;
      }

      const requireSecret = this.getRequireDeviceSecret();
      const allowed = Boolean(device.isAllowed) && (!requireSecret || Boolean(device.deviceSecret));
      if (!allowed) {
        const reason = !device.isAllowed ? 'not_allowed' : 'missing_secret';
        this.logger.warn(`Heartbeat from non-allowed device ${deviceId} ignored (${reason})`);
      }
      return allowed;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      this.logger.error(`Heartbeat allowlist check failed for ${deviceId}: ${message}`);
      return false;
    }
  }

  private async isDeviceAllowed(deviceId: string): Promise<boolean> {
    const cached = this.deviceAllowCache.get(deviceId);
    const now = Date.now();
    if (cached && now - cached.checkedAt < this.deviceAllowTtlMs) {
      return cached.allowed;
    }

    const requireSecret = this.getRequireDeviceSecret();

    try {
      const device = await this.prisma.device.findUnique({
        where: { deviceId },
        select: { isAllowed: true, deviceSecret: true },
      });
      const hasSecret = Boolean(device?.deviceSecret);
      const allowed = Boolean(device?.isAllowed) && (!requireSecret || hasSecret);
      this.deviceAllowCache.set(deviceId, { allowed, hasSecret, checkedAt: now });
      if (!allowed) {
        const reason = !device
          ? 'unknown_device'
          : !device.isAllowed
            ? 'not_allowed'
            : 'missing_secret';
        this.logger.warn(`Message from non-allowed device ${deviceId} ignored (${reason})`);
        await this.alerts.raise({
          type: OperationalAlertType.DEVICE_UNAUTHORIZED,
          severity: OperationalAlertSeverity.HIGH,
          message: `Unauthorized device message from ${deviceId}`,
          entity: 'Device',
          entityId: deviceId,
          metadata: { reason, requireSecret },
        });
      }
      return allowed;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      this.logger.error(`Device allowlist check failed for ${deviceId}: ${message}`);
      return false;
    }
  }

  private isValidTelemetryPayload(data: Record<string, unknown>): boolean {
    if (!this.isValidTimestamp(data['timestamp'])) return false;
    return true;
  }

  private isValidAlarmPayload(data: Record<string, unknown>): boolean {
    if (!this.isValidTimestamp(data['timestamp'])) return false;
    if (typeof data['message'] !== 'string' || data['message'].trim() === '') {
      this.logger.warn('Alarm payload missing message');
      return false;
    }
    return true;
  }

  private isValidEventPayload(data: Record<string, unknown>): boolean {
    if (!this.isValidTimestamp(data['timestamp'])) return false;
    return true;
  }

  private isValidHeartbeatPayload(data: Record<string, unknown>): boolean {
    if (!this.isValidTimestamp(data['timestamp'])) return false;
    return true;
  }

  private isValidConfigAckPayload(data: Record<string, unknown>): boolean {
    if (!this.isValidTimestamp(data['timestamp'])) return false;
    if (typeof data['status'] !== 'string') {
      this.logger.warn('Config ACK payload missing status');
      return false;
    }
    if (typeof data['configVersion'] !== 'number') {
      this.logger.warn('Config ACK payload missing configVersion');
      return false;
    }
    if (data['configHash'] !== undefined && typeof data['configHash'] !== 'string') {
      this.logger.warn('Config ACK payload invalid configHash');
      return false;
    }
    return true;
  }

  private isValidCredentialsAckPayload(data: Record<string, unknown>): boolean {
    if (!this.isValidTimestamp(data['timestamp'])) return false;
    if (typeof data['rotationId'] !== 'string' || !data['rotationId']) {
      this.logger.warn('Credentials ACK payload missing rotationId');
      return false;
    }
    if (data['status'] !== 'saved' && data['status'] !== 'error') {
      this.logger.warn('Credentials ACK payload invalid status');
      return false;
    }
    return true;
  }

  private isValidOtaStatusPayload(data: Record<string, unknown>): boolean {
    if (typeof data['updateId'] !== 'string' || !data['updateId']) {
      this.logger.warn('OTA status payload missing updateId');
      return false;
    }
    if (typeof data['status'] !== 'string' || !data['status']) {
      this.logger.warn('OTA status payload missing status');
      return false;
    }
    const validStatuses = ['downloading', 'verifying', 'applying', 'rebooting', 'success', 'error', 'skipped'];
    if (!validStatuses.includes((data['status'] as string).toLowerCase())) {
      this.logger.warn(`OTA status payload invalid status: ${data['status']}`);
      return false;
    }
    return true;
  }

  private isValidTimestamp(value: unknown): boolean {
    if (value == null) return true;
    if (typeof value !== 'string') {
      this.logger.warn('Invalid timestamp type');
      return false;
    }
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      this.logger.warn('Invalid timestamp format');
      return false;
    }
    return true;
  }
}
