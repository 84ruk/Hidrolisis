/** Topics MQTT del lifecycle F4 — fuente de verdad del path. */

export const LIFECYCLE_MQTT_QOS = 1 as const;
export const LIFECYCLE_MQTT_RETAIN = false;

export function topicCredentialsPrepare(mqttDeviceId: string): string {
  return `reactor/${mqttDeviceId}/credentials/prepare`;
}

export function topicCredentialsCommit(mqttDeviceId: string): string {
  return `reactor/${mqttDeviceId}/credentials/commit`;
}

export function topicCredentialsFinalize(mqttDeviceId: string): string {
  return `reactor/${mqttDeviceId}/credentials/finalize`;
}

export function topicCredentialsAbort(mqttDeviceId: string): string {
  return `reactor/${mqttDeviceId}/credentials/abort`;
}

export function topicCredentialsSaved(mqttDeviceId: string): string {
  return `reactor/${mqttDeviceId}/credentials/saved`;
}

export function topicCredentialsConnected(mqttDeviceId: string): string {
  return `reactor/${mqttDeviceId}/credentials/connected`;
}

export function topicCredentialsFinalized(mqttDeviceId: string): string {
  return `reactor/${mqttDeviceId}/credentials/finalized`;
}

/** Extrae MQTT deviceId del topic reactor/{id}/credentials/... */
export function extractMqttDeviceIdFromCredentialsTopic(topic: string): string | null {
  const match = topic.match(/^reactor\/([^/]+)\/credentials\/(prepare|commit|finalize|abort|saved|connected|finalized)$/);
  return match?.[1] ?? null;
}

export type CredentialsInboundKind = 'saved' | 'connected' | 'finalized';

export function credentialsInboundKind(topic: string): CredentialsInboundKind | null {
  if (topic.endsWith('/credentials/saved')) return 'saved';
  if (topic.endsWith('/credentials/connected')) return 'connected';
  if (topic.endsWith('/credentials/finalized')) return 'finalized';
  return null;
}

/**
 * Valida rotationId del payload. Nunca usar deviceId del JSON como identidad.
 */
export function parseRotationId(payload: Record<string, unknown>): string | null {
  const raw = payload['rotationId'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^[a-fA-F0-9]{32}$/.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

export function isValidSavedStatus(payload: Record<string, unknown>): 'saved' | 'error' | null {
  const status = payload['status'];
  if (status === 'saved' || status === 'error') return status;
  return null;
}
