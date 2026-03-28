import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as mqtt from 'mqtt';
import { PrismaService } from '../prisma/prisma.service';
import {
  MQTT_EVENTS,
  TelemetryPayload,
  AlarmPayload,
  EventPayload,
  HeartbeatPayload,
  ConfigAckPayload,
} from './mqtt.types';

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
  private readonly deviceAllowCache = new Map<string, { allowed: boolean; checkedAt: number }>();
  private readonly deviceAllowTtlMs = 10_000;

  constructor(
    private readonly config: ConfigService,
    private readonly events: EventEmitter2,
    private readonly prisma: PrismaService,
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
      void this.handleMessage(topic, payload);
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
    this.client.subscribe('reactor/+/heartbeat',  { qos: 0 });
    this.client.subscribe('reactor/+/config/ack', { qos: 1 });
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
      this.events.emit(MQTT_EVENTS.HEARTBEAT, { deviceId, ...data } as HeartbeatPayload);

    } else if (topic.endsWith('/config/ack')) {
      if (!(await this.isDeviceAllowed(deviceId))) return;
      if (!this.isValidConfigAckPayload(data)) return;
      this.events.emit(MQTT_EVENTS.CONFIG_ACK, { deviceId, ...data } as ConfigAckPayload);
    }
  }

  private async isDeviceAllowed(deviceId: string): Promise<boolean> {
    const cached = this.deviceAllowCache.get(deviceId);
    const now = Date.now();
    if (cached && now - cached.checkedAt < this.deviceAllowTtlMs) {
      return cached.allowed;
    }

    try {
      const device = await this.prisma.device.findUnique({
        where: { deviceId },
        select: { isAllowed: true },
      });
      const allowed = Boolean(device?.isAllowed);
      this.deviceAllowCache.set(deviceId, { allowed, checkedAt: now });
      if (!allowed) {
        this.logger.warn(`Message from non-allowed device ${deviceId} ignored`);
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
