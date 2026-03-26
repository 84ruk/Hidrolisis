import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as mqtt from 'mqtt';
import { MQTT_EVENTS, TelemetryPayload, AlarmPayload, EventPayload } from './mqtt.types';

@Injectable()
export class MqttService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MqttService.name);
  private client!: mqtt.MqttClient;

  constructor(
    private readonly config: ConfigService,
    private readonly events: EventEmitter2,
  ) {}

  onModuleInit(): void {
    const brokerUrl = this.config.get<string>('mqtt.brokerUrl', 'mqtt://localhost:1883');
    const clientId = this.config.get<string>('mqtt.clientId', 'reactor-backend');

    this.client = mqtt.connect(brokerUrl, { clientId });

    this.client.on('connect', () => {
      this.logger.log(`Connected to MQTT broker: ${brokerUrl}`);
      this.client.subscribe('reactor/+/telemetry', { qos: 0 });
      this.client.subscribe('reactor/+/alarm', { qos: 1 });
      this.client.subscribe('reactor/+/event', { qos: 1 });
    });

    this.client.on('message', (topic, payload) => {
      this.handleMessage(topic, payload);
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

  publish(topic: string, payload: object, qos: 0 | 1 | 2 = 1): void {
    this.client.publish(topic, JSON.stringify(payload), { qos });
  }

  private handleMessage(topic: string, rawPayload: Buffer): void {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(rawPayload.toString());
    } catch {
      this.logger.warn(`Invalid JSON on topic ${topic}`);
      return;
    }

    // Extract deviceId from topic: reactor/{deviceId}/...
    const parts = topic.split('/');
    const deviceId = parts[1];
    if (!deviceId) return;

    if (topic.endsWith('/telemetry')) {
      const payload: TelemetryPayload = { deviceId, ...data } as TelemetryPayload;
      this.events.emit(MQTT_EVENTS.TELEMETRY, payload);
    } else if (topic.endsWith('/alarm')) {
      const payload: AlarmPayload = { deviceId, ...data } as AlarmPayload;
      this.events.emit(MQTT_EVENTS.ALARM, payload);
    } else if (topic.endsWith('/event')) {
      const payload: EventPayload = { deviceId, ...data } as EventPayload;
      this.events.emit(MQTT_EVENTS.EVENT, payload);
    }
  }
}
