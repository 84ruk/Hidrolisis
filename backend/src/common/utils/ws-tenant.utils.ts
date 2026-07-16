/**
 * Helpers neutrales de rooms WebSocket multi-tenant.
 * Compartidos por `device:update`, `telemetry` y `alarm` (emisión F2+).
 * Documentación: backend/docs/TELEMETRY_ALARM_WS_CONTRACT.md
 */

export const WS_ROOM_SUPERADMIN = 'superadmin' as const;

export function tenantWsRoom(tenantId: string): string {
  return `tenant:${tenantId}`;
}

/**
 * Rooms destino para emisión WS dirigida por tenant.
 * tenantId null → solo superadmin (device sin tenant o desconocido).
 */
export function resolveTenantWsEmitRooms(tenantId: string | null): string[] {
  if (!tenantId) {
    return [WS_ROOM_SUPERADMIN];
  }
  return [tenantWsRoom(tenantId), WS_ROOM_SUPERADMIN];
}
