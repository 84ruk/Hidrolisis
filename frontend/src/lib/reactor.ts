import { api } from './api';

// ── Types ─────────────────────────────────────────────────

export type ReactorState =
  | 'IDLE' | 'PRECHECK' | 'PREHEAT' | 'STABILIZE'
  | 'REACTION' | 'INACTIVATION' | 'COMPLETE' | 'ALARM' | 'MANUAL';

export type LotStatus = 'IDLE' | 'RUNNING' | 'COMPLETED' | 'ABORTED';
export type AlarmSeverity = 'WARNING' | 'CRITICAL';
export type AlarmType =
  | 'TEMP_SENSOR_FAIL' | 'TEMP_OVER_LIMIT' | 'PH_SENSOR_FAIL'
  | 'PH_DOSE_LIMIT' | 'TANK_EMPTY' | 'EMERGENCY_STOP'
  | 'RESTART_DURING_PROCESS' | 'GENERIC';

export interface Recipe {
  id: string;
  baseId: string | null;
  version: number;
  isLatest: boolean;
  name: string;
  targetTempC: number;
  pHMin: number;
  pHMax: number;
  reactionDurationMin: number;
  inactivationTempC: number;
  inactivationDurationMin: number;
  createdAt: string;
}

export interface Lot {
  id: string;
  recipeId: string;
  recipe: Recipe;
  status: LotStatus;
  startedAt: string | null;
  completedAt: string | null;
  notes: string | null;
  createdAt: string;
}

export interface TelemetryReading {
  id: string;
  lotId: string | null;
  deviceId: string;
  timestamp: string;
  tempC: number | null;
  pH: number | null;
  heaterOn: boolean;
  pumpActive: boolean;
  reactorState: ReactorState;
}

export interface Alarm {
  id: string;
  lotId: string | null;
  deviceId: string;
  type: AlarmType;
  severity: AlarmSeverity;
  message: string;
  resolvedAt: string | null;
  createdAt: string;
}

export interface PaginatedLots {
  data: Lot[];
  total: number;
  page: number;
  limit: number;
}

export interface ReactorStats {
  devices: { online: number; stale: number; offline: number; updating: number; total: number };
  lots: { running: number; idle: number; total: number };
  activeAlarms: number;
  activeOperationalAlerts: number;
}

// ── Recipe API ───────────────────────────────────────────

export async function getRecipes() {
  return api<Recipe[]>('/reactor/recipes');
}

export async function getRecipeHistory(id: string) {
  return api<Recipe[]>(`/reactor/recipes/${id}/history`);
}

export async function createRecipe(dto: Omit<Recipe, 'id' | 'baseId' | 'version' | 'isLatest' | 'createdAt'>) {
  return api<Recipe>('/reactor/recipes', {
    method: 'POST',
    body: JSON.stringify(dto),
  });
}

export async function updateRecipe(id: string, dto: Partial<Omit<Recipe, 'id' | 'baseId' | 'version' | 'isLatest' | 'createdAt'>>) {
  return api<Recipe>(`/reactor/recipes/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(dto),
  });
}

// ── Stats ────────────────────────────────────────────────

export async function getStats() {
  return api<ReactorStats>('/reactor/stats');
}

// ── Lot API ──────────────────────────────────────────────

export async function getLots(opts?: { page?: number; limit?: number; status?: LotStatus; recipeId?: string }) {
  const params = new URLSearchParams();
  if (opts?.page) params.set('page', String(opts.page));
  if (opts?.limit) params.set('limit', String(opts.limit));
  if (opts?.status) params.set('status', opts.status);
  if (opts?.recipeId) params.set('recipeId', opts.recipeId);
  const qs = params.toString();
  return api<PaginatedLots>(`/reactor/lots${qs ? `?${qs}` : ''}`);
}

export async function getLot(id: string) {
  return api<Lot & { telemetry: TelemetryReading[]; alarms: Alarm[] }>(`/reactor/lots/${id}`);
}

export async function createLot(dto: { recipeId: string; notes?: string }) {
  return api<Lot>('/reactor/lots', {
    method: 'POST',
    body: JSON.stringify(dto),
  });
}

export async function updateLotStatus(id: string, status: LotStatus) {
  return api<Lot>(`/reactor/lots/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

// ── Devices ───────────────────────────────────────────────

export async function getDevices() {
  return api<string[]>('/reactor/devices');
}

// ── Telemetry & Alarms ───────────────────────────────────

export async function getTelemetry(opts?: { lotId?: string; deviceId?: string; limit?: number }) {
  const params = new URLSearchParams();
  if (opts?.lotId) params.set('lotId', opts.lotId);
  if (opts?.deviceId) params.set('deviceId', opts.deviceId);
  if (opts?.limit) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return api<TelemetryReading[]>(`/reactor/telemetry${qs ? `?${qs}` : ''}`);
}

export async function getAlarms(deviceId?: string) {
  const qs = deviceId ? `?deviceId=${deviceId}` : '';
  return api<Alarm[]>(`/reactor/alarms${qs}`);
}

export async function resolveAlarm(id: string) {
  return api<Alarm>(`/reactor/alarms/${id}/resolve`, { method: 'PATCH' });
}

export async function sendCommand(
  deviceId: string,
  command: string,
  payload?: Record<string, unknown>,
) {
  return api<{ sent: boolean; topic: string; command: string }>('/reactor/command', {
    method: 'POST',
    body: JSON.stringify({ deviceId, command, ...(payload ? { payload } : {}) }),
  });
}
