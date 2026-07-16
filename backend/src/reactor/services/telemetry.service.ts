import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../prisma/prisma.service';
import { MQTT_EVENTS, TelemetryPayload } from '../../mqtt/mqtt.types';
import { ReactorGateway } from '../reactor.gateway';
import { resolveTenantIdForDevice } from '../../common/utils/resolve-device-tenant';
import {
  assertTenantAccessToDevice,
  assertTenantAccessToLot,
  resolveDeviceIdInFilter,
  resolveDeviceIdsForTenantFilter,
} from '../../common/utils/reactor-tenant.utils';
import type { UserResponse } from '../../users/users.service';

@Injectable()
export class TelemetryService {
  private readonly logger = new Logger(TelemetryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: ReactorGateway,
  ) {}

  @OnEvent(MQTT_EVENTS.TELEMETRY)
  async handleTelemetry(payload: TelemetryPayload): Promise<void> {
    const valid = await this.isSensorDataValid(payload);
    if (!valid) return;

    const reading = await this.prisma.telemetryReading.create({
      data: {
        deviceId: payload.deviceId,
        lotId: payload.lotId ?? null,
        timestamp: payload.timestamp ? new Date(payload.timestamp) : new Date(),
        tempC: payload.tempC ?? null,
        pH: payload.pH ?? null,
        heaterOn: payload.heaterOn ?? false,
        pumpActive: payload.pumpActive ?? false,
        reactorState: payload.state ?? 'IDLE',
      },
    });

    try {
      const tenantId = await resolveTenantIdForDevice(this.prisma, payload.deviceId);
      this.gateway.emitTelemetry(reading, tenantId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to emit telemetry ${reading.id} via WebSocket: ${msg}`);
    }
  }

  private async isSensorDataValid(payload: TelemetryPayload): Promise<boolean> {
    const deviceConfig = await this.prisma.deviceConfig.findUnique({
      where: { deviceId: payload.deviceId },
      select: {
        tempRangeMin: true,
        tempRangeMax: true,
        sensorPhMin: true,
        sensorPhMax: true,
      },
    });

    if (!deviceConfig) {
      this.logger.warn(
        `No DeviceConfig found for ${payload.deviceId} — sensor range validation skipped`,
      );
      return true;
    }

    if (payload.tempC !== undefined && payload.tempC !== null) {
      if (payload.tempC < deviceConfig.tempRangeMin || payload.tempC > deviceConfig.tempRangeMax) {
        this.logger.warn(
          `Out-of-range tempC=${payload.tempC} (allowed [${deviceConfig.tempRangeMin}, ${deviceConfig.tempRangeMax}]) from device ${payload.deviceId} — reading discarded`,
        );
        return false;
      }
    }

    if (payload.pH !== undefined && payload.pH !== null) {
      if (payload.pH < deviceConfig.sensorPhMin || payload.pH > deviceConfig.sensorPhMax) {
        this.logger.warn(
          `Out-of-range pH=${payload.pH} (allowed [${deviceConfig.sensorPhMin}, ${deviceConfig.sensorPhMax}]) from device ${payload.deviceId} — reading discarded`,
        );
        return false;
      }
    }

    return true;
  }

  async getLatest(
    opts: { lotId?: string; deviceId?: string; limit?: number },
    tenantFilter?: string,
    actor?: UserResponse,
  ) {
    if (actor && opts.lotId) {
      await assertTenantAccessToLot(this.prisma, actor, opts.lotId);
    }
    if (actor && opts.deviceId) {
      await assertTenantAccessToDevice(this.prisma, actor, opts.deviceId);
    }

    const deviceInFilter = await resolveDeviceIdInFilter(this.prisma, tenantFilter);

    return this.prisma.telemetryReading.findMany({
      where: {
        ...deviceInFilter,
        ...(opts.lotId && { lotId: opts.lotId }),
        ...(opts.deviceId && { deviceId: opts.deviceId }),
      },
      orderBy: { timestamp: 'desc' },
      take: opts.limit ?? 100,
    });
  }

  /** Lista de deviceIds con telemetría, acotada al tenant del actor. */
  async getDeviceIds(tenantFilter?: string): Promise<string[]> {
    const allowedIds = await resolveDeviceIdsForTenantFilter(this.prisma, tenantFilter);
    const rows = await this.prisma.telemetryReading.findMany({
      distinct: ['deviceId'],
      where: allowedIds === undefined ? {} : { deviceId: { in: allowedIds } },
      select: { deviceId: true },
      orderBy: { deviceId: 'asc' },
    });
    return rows.map((r) => r.deviceId);
  }
}
