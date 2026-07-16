import type {
  DeviceSnapshot,
  DeviceUpdateEvent,
  DeviceWithWsMeta,
} from './device-update.types';

/** Mínimo requerido para ordenar/fusionar; el resto del snapshot se preserva. */
export type DeviceMergeable = {
  deviceId: string;
  updatedAt: string;
  _wsVersion?: number;
};

/** Parsea `updatedAt` a epoch ms; inválido → 0. */
export function parseUpdatedAtMs(updatedAt: string | undefined | null): number {
  if (!updatedAt) return 0;
  const t = Date.parse(updatedAt);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Decide si aplicar un update según `updatedAt` (principal) y `version` WS (desempate).
 * `incomingWsVersion` undefined → origen REST/polling (no compara version).
 */
export function shouldApplyDeviceUpdate(
  current: DeviceMergeable | undefined,
  incomingUpdatedAt: string,
  incomingWsVersion?: number,
): boolean {
  if (!current) return true;

  const tIn = parseUpdatedAtMs(incomingUpdatedAt);
  const tCur = parseUpdatedAtMs(current.updatedAt);

  if (tIn > tCur) return true;
  if (tIn < tCur) return false;

  if (incomingWsVersion === undefined) return false;
  return incomingWsVersion > (current._wsVersion ?? 0);
}

/** Fusiona evento WS; retorna null si el evento es más viejo y debe ignorarse. */
export function mergeDeviceFromWs<T extends DeviceMergeable>(
  current: T | undefined,
  event: DeviceUpdateEvent,
): T | null {
  if (!shouldApplyDeviceUpdate(current, event.updatedAt, event.version)) {
    return null;
  }

  return {
    ...(current ?? {}),
    ...event.device,
    updatedAt: event.updatedAt,
    _wsVersion: event.version,
  } as unknown as T;
}

/** Fusiona snapshot REST; retorna null si el polling es más viejo que el estado local. */
export function mergeDeviceFromRest<T extends DeviceMergeable>(
  current: T | undefined,
  incoming: DeviceSnapshot,
): T | null {
  if (!shouldApplyDeviceUpdate(current, incoming.updatedAt)) {
    return null;
  }

  return {
    ...(current ?? {}),
    ...incoming,
    _wsVersion: current?._wsVersion,
  } as unknown as T;
}

/**
 * Fusiona lista de polling con estado actual sin reemplazo ciego.
 * - Por device: aplica REST solo si `updatedAt` es más nuevo.
 * - Devices solo en REST → se agregan.
 * - Devices solo en estado local → se conservan (no borrado automático).
 */
export function mergeDeviceListFromRest<T extends DeviceMergeable>(
  currentList: T[],
  incomingList: DeviceSnapshot[],
): T[] {
  const currentById = new Map(currentList.map((d) => [d.deviceId, d]));
  const seen = new Set<string>();
  const result: T[] = [];

  for (const incoming of incomingList) {
    seen.add(incoming.deviceId);
    const current = currentById.get(incoming.deviceId);
    const merged = mergeDeviceFromRest(current, incoming);
    result.push(merged ?? current ?? ({ ...incoming } as unknown as T));
  }

  for (const current of currentList) {
    if (!seen.has(current.deviceId)) {
      result.push(current);
    }
  }

  return result;
}

/** Inserta o actualiza un device en lista a partir de envelope WS. */
export function upsertDeviceFromWs<T extends DeviceMergeable>(
  list: T[],
  event: DeviceUpdateEvent,
): T[] {
  const index = list.findIndex((d) => d.deviceId === event.device.deviceId);
  const current = index >= 0 ? list[index] : undefined;
  const merged = mergeDeviceFromWs(current, event);
  if (!merged) return list;

  if (index < 0) return [...list, merged];
  return list.map((d, i) => (i === index ? merged : d));
}
