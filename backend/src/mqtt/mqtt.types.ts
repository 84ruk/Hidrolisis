import { AlarmSeverity, AlarmType, ReactorState } from '@prisma/client';

// ──────────────────────────────────────────────────────────────────────────────
// Reactor telemetry & process payloads
// ──────────────────────────────────────────────────────────────────────────────

export interface TelemetryPayload {
  deviceId: string;
  timestamp?: string;
  tempC?: number;
  pH?: number;
  heaterOn?: boolean;
  pumpActive?: boolean;
  state?: ReactorState;
  lotId?: string;
}

export interface AlarmPayload {
  deviceId: string;
  timestamp?: string;
  type?: AlarmType;
  severity?: AlarmSeverity;
  message: string;
  lotId?: string;
}

export interface EventPayload {
  deviceId: string;
  timestamp?: string;
  state: ReactorState;
  lotId?: string;
  message?: string;
}

// ──────────────────────────────────────────────────────────────────────────────
// Device management payloads
// ──────────────────────────────────────────────────────────────────────────────

/** Publicado por el ESP32 cada 30 segundos para mantener presencia y reportar estado. */
export interface HeartbeatPayload {
  deviceId: string;
  timestamp?: string;
  firmwareVersion?: string;
  freeHeapBytes?: number;
  uptimeSeconds?: number;
  ipAddress?: string;
  /** Versión de config que el device tiene actualmente en NVS. */
  configVersion?: number;
  /** MAC address WiFi del ESP32. Usado para detección de conflictos de hardware. */
  macAddress?: string;
}

/** Publicado por el ESP32 tras recibir y procesar un config push. */
export interface ConfigAckPayload {
  deviceId: string;
  configVersion: number;
  /** applied | rejected | already_applied */
  status: 'applied' | 'rejected' | 'already_applied';
  /** Hash SHA256 del payload de config recibido (opcional). */
  configHash?: string;
  /** Descripción del error si status = rejected. */
  reason?: string;
  /** Campos específicos que fallaron la validación. */
  rejectedFields?: string[];
  /** Versión de firmware del ESP32 al momento del ACK. */
  firmwareVersion?: string;
  timestamp: string;
}

// ──────────────────────────────────────────────────────────────────────────────
// Eventos internos (EventEmitter2)
// ──────────────────────────────────────────────────────────────────────────────

/** Publicado por el ESP32 tras guardar nuevas credenciales recibidas vía MQTT (F4-B legacy). */
export interface CredentialsAckPayload {
  deviceId: string;
  rotationId: string;
  /** saved | error */
  status: 'saved' | 'error';
  firmwareVersion?: string;
  timestamp: string;
}

/** Inbound F4 lifecycle — deviceId siempre del topic, no del JSON. */
export interface CredentialsLifecycleInboundPayload {
  deviceId: string;
  rotationId: string;
  status?: 'saved' | 'error';
}

/** Publicado por el ESP32 durante el proceso OTA (F6-A). */
export interface OtaStatusPayload {
  deviceId: string;
  updateId: string;
  /** downloading | verifying | applying | rebooting | error | skipped */
  status: string;
  firmwareVersion?: string;
  detail?: string;
  timestamp?: string;
}

export const MQTT_EVENTS = {
  // Proceso
  TELEMETRY:       'mqtt.telemetry',
  ALARM:           'mqtt.alarm',
  EVENT:           'mqtt.event',
  // Gestión de dispositivos
  HEARTBEAT:       'mqtt.heartbeat',
  CONFIG_ACK:      'mqtt.config.ack',
  OTA_STATUS:      'mqtt.ota.status',
  // Rotación de credenciales (F4-B legacy)
  CREDENTIALS_ACK: 'mqtt.credentials.ack',
  // Lifecycle F4
  CREDENTIALS_SAVED:     'mqtt.credentials.saved',
  CREDENTIALS_CONNECTED: 'mqtt.credentials.connected',
  CREDENTIALS_FINALIZED: 'mqtt.credentials.finalized',
} as const;
