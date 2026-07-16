import { api } from './api';

export type OperationalAlertType =
  | 'CONFIG_RETRY_EXHAUSTED'
  | 'DEVICE_UNAUTHORIZED'
  | 'CONFIG_REJECTED'
  | 'MAC_CONFLICT';

export type OperationalAlertSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type OperationalAlert = {
  id: string;
  type: OperationalAlertType;
  severity: OperationalAlertSeverity;
  message: string;
  entity: string | null;
  entityId: string | null;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  resolvedByEmail: string | null;
  metadata: Record<string, unknown> | null;
};

export type AlertsResponse = {
  data: OperationalAlert[];
  total: number;
};

export async function getAlerts(params?: {
  page?: number;
  limit?: number;
  resolved?: boolean;
  type?: OperationalAlertType;
  severity?: OperationalAlertSeverity;
  entity?: string;
  entityId?: string;
  from?: string;
  to?: string;
}) {
  const qs = new URLSearchParams();
  if (params?.page) qs.set('page', String(params.page));
  if (params?.limit) qs.set('limit', String(params.limit));
  if (params?.resolved !== undefined) qs.set('resolved', String(params.resolved));
  if (params?.type) qs.set('type', params.type);
  if (params?.severity) qs.set('severity', params.severity);
  if (params?.entity) qs.set('entity', params.entity);
  if (params?.entityId) qs.set('entityId', params.entityId);
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);

  const suffix = qs.toString();
  return api<AlertsResponse>(`/alerts${suffix ? `?${suffix}` : ''}`);
}

export async function resolveAlert(id: string) {
  return api<OperationalAlert>(`/alerts/${id}/resolve`, { method: 'PATCH' });
}
