'use client';

import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { getApiBaseUrl } from '@/lib/env';
import {
  DEVICE_UPDATE_EVENT,
  type DeviceUpdateEvent,
} from '@/lib/devices/device-update.types';

/**
 * Escucha eventos `device:update` del WebSocket del backend.
 *
 * F5: entrega el envelope completo para que el consumidor use `version` en merge.
 */
export function useDeviceSocket(
  onDeviceUpdate: (event: DeviceUpdateEvent) => void,
): void {
  const callbackRef = useRef(onDeviceUpdate);
  callbackRef.current = onDeviceUpdate;

  useEffect(() => {
    const socket = io(getApiBaseUrl(), {
      withCredentials: true,
      transports: ['websocket'],
    });

    socket.on(DEVICE_UPDATE_EVENT, (event: DeviceUpdateEvent) => {
      callbackRef.current(event);
    });

    return () => {
      socket.disconnect();
    };
  }, []);
}
