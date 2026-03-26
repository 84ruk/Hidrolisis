'use client';

import { useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { getApiBaseUrl } from '@/lib/env';
import type { TelemetryReading, Alarm } from '@/lib/reactor';

const MAX_BUFFER = 100;

export function useTelemetry(
  initialReadings: TelemetryReading[] = [],
  deviceId?: string | null,
  /** Clave que el padre incrementa cuando termina de cargar datos del dispositivo actual (para sincronizar al cambiar de reactor). */
  initialSyncKey?: number,
) {
  const [readings, setReadings] = useState<TelemetryReading[]>(initialReadings);
  const [alarms, setAlarms] = useState<Alarm[]>([]);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    setReadings(initialReadings);
    setAlarms([]);
  }, [initialSyncKey ?? 0]);

  useEffect(() => {
    const socket = io(getApiBaseUrl(), { withCredentials: true, transports: ['websocket'] });
    socketRef.current = socket;

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));

    socket.on('telemetry', (reading: TelemetryReading) => {
      if (deviceId != null && reading.deviceId !== deviceId) return;
      setReadings((prev) => {
        const next = [reading, ...prev];
        return next.length > MAX_BUFFER ? next.slice(0, MAX_BUFFER) : next;
      });
    });

    socket.on('alarm', (alarm: Alarm) => {
      if (deviceId != null && alarm.deviceId !== deviceId) return;
      setAlarms((prev) => [alarm, ...prev]);
    });

    return () => {
      socket.disconnect();
    };
  }, [deviceId ?? '']);

  const latest = readings[0] ?? null;

  return { readings, latest, alarms, connected };
}
