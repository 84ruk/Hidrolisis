import { AlarmSeverity, AlarmType, ReactorState } from '@prisma/client';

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

export const MQTT_EVENTS = {
  TELEMETRY: 'mqtt.telemetry',
  ALARM: 'mqtt.alarm',
  EVENT: 'mqtt.event',
} as const;
