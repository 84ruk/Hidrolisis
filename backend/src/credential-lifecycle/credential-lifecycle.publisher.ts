/**
 * Puerto de publicación MQTT del lifecycle (F4).
 * Tests usan fake; producción usa adaptador MqttService.
 * Un publisher no configurado DEBE fallar — nunca simular éxito.
 */

export const CREDENTIAL_LIFECYCLE_PUBLISHER = Symbol('CREDENTIAL_LIFECYCLE_PUBLISHER');

export interface CredentialLifecyclePublisher {
  publishPrepare(mqttDeviceId: string, rotationId: string, password: string): Promise<void>;
  publishCommit(mqttDeviceId: string, rotationId: string): Promise<void>;
  publishFinalize(mqttDeviceId: string, rotationId: string): Promise<void>;
  publishAbort(mqttDeviceId: string, rotationId: string, reason?: string): Promise<void>;
}

/**
 * Falla explícitamente si se intenta publicar sin adaptador MQTT cableado.
 * Sustituye al antiguo Noop que simulaba éxito.
 */
export class UnconfiguredCredentialLifecyclePublisher implements CredentialLifecyclePublisher {
  private fail(method: string): never {
    throw new Error(
      `CredentialLifecyclePublisher not configured — cannot ${method}. ` +
        `Wire MqttCredentialLifecyclePublisher or inject a test fake.`,
    );
  }

  async publishPrepare(): Promise<void> {
    this.fail('publishPrepare');
  }

  async publishCommit(): Promise<void> {
    this.fail('publishCommit');
  }

  async publishFinalize(): Promise<void> {
    this.fail('publishFinalize');
  }

  async publishAbort(): Promise<void> {
    this.fail('publishAbort');
  }
}
