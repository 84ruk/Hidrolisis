import { Injectable, Logger } from '@nestjs/common';
import { MqttService } from '../mqtt/mqtt.service';
import type { CredentialLifecyclePublisher } from './credential-lifecycle.publisher';
import {
  LIFECYCLE_MQTT_QOS,
  LIFECYCLE_MQTT_RETAIN,
  topicCredentialsAbort,
  topicCredentialsCommit,
  topicCredentialsFinalize,
  topicCredentialsPrepare,
} from './credential-lifecycle.topics';

@Injectable()
export class MqttCredentialLifecyclePublisher implements CredentialLifecyclePublisher {
  private readonly logger = new Logger(MqttCredentialLifecyclePublisher.name);

  constructor(private readonly mqtt: MqttService) {}

  async publishPrepare(
    mqttDeviceId: string,
    rotationId: string,
    password: string,
  ): Promise<void> {
    const topic = topicCredentialsPrepare(mqttDeviceId);
    const payload = JSON.stringify({ rotationId, password });
    this.mqtt.publish(topic, payload, {
      qos: LIFECYCLE_MQTT_QOS,
      retain: LIFECYCLE_MQTT_RETAIN,
    });
    this.logger.log(
      `Published prepare rotation ${rotationId.slice(0, 8)}… → ${mqttDeviceId}`,
    );
  }

  async publishCommit(mqttDeviceId: string, rotationId: string): Promise<void> {
    const topic = topicCredentialsCommit(mqttDeviceId);
    this.mqtt.publish(topic, JSON.stringify({ rotationId }), {
      qos: LIFECYCLE_MQTT_QOS,
      retain: LIFECYCLE_MQTT_RETAIN,
    });
    this.logger.log(
      `Published commit rotation ${rotationId.slice(0, 8)}… → ${mqttDeviceId}`,
    );
  }

  async publishFinalize(mqttDeviceId: string, rotationId: string): Promise<void> {
    const topic = topicCredentialsFinalize(mqttDeviceId);
    this.mqtt.publish(topic, JSON.stringify({ rotationId }), {
      qos: LIFECYCLE_MQTT_QOS,
      retain: LIFECYCLE_MQTT_RETAIN,
    });
    this.logger.log(
      `Published finalize rotation ${rotationId.slice(0, 8)}… → ${mqttDeviceId}`,
    );
  }

  async publishAbort(
    mqttDeviceId: string,
    rotationId: string,
    reason?: string,
  ): Promise<void> {
    const topic = topicCredentialsAbort(mqttDeviceId);
    this.mqtt.publish(
      topic,
      JSON.stringify({ rotationId, ...(reason ? { reason } : {}) }),
      { qos: LIFECYCLE_MQTT_QOS, retain: LIFECYCLE_MQTT_RETAIN },
    );
    this.logger.log(
      `Published abort rotation ${rotationId.slice(0, 8)}… → ${mqttDeviceId}`,
    );
  }
}
