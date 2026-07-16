/**
 * Puerto de publicación MQTT del lifecycle (F4).
 * La implementación real se cableará en un slice posterior; tests usan fake.
 */

export const CREDENTIAL_LIFECYCLE_PUBLISHER = Symbol('CREDENTIAL_LIFECYCLE_PUBLISHER');

export interface CredentialLifecyclePublisher {
  publishPrepare(mqttDeviceId: string, rotationId: string, password: string): Promise<void>;
  publishCommit(mqttDeviceId: string, rotationId: string): Promise<void>;
  publishFinalize(mqttDeviceId: string, rotationId: string): Promise<void>;
  publishAbort(mqttDeviceId: string, rotationId: string, reason?: string): Promise<void>;
}

/** No-op por defecto hasta cablear MqttService. */
export class NoopCredentialLifecyclePublisher implements CredentialLifecyclePublisher {
  async publishPrepare(): Promise<void> {}
  async publishCommit(): Promise<void> {}
  async publishFinalize(): Promise<void> {}
  async publishAbort(): Promise<void> {}
}
