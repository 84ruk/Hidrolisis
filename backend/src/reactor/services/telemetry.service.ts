import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../prisma/prisma.service';
import { MQTT_EVENTS, TelemetryPayload } from '../../mqtt/mqtt.types';
import { ReactorGateway } from '../reactor.gateway';

@Injectable()
export class TelemetryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: ReactorGateway,
  ) {}

  @OnEvent(MQTT_EVENTS.TELEMETRY)
  async handleTelemetry(payload: TelemetryPayload): Promise<void> {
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
    this.gateway.emitTelemetry(reading);
  }

  async getLatest(opts: { lotId?: string; deviceId?: string; limit?: number }) {
    return this.prisma.telemetryReading.findMany({
      where: {
        ...(opts.lotId && { lotId: opts.lotId }),
        ...(opts.deviceId && { deviceId: opts.deviceId }),
      },
      orderBy: { timestamp: 'desc' },
      take: opts.limit ?? 100,
    });
  }

  /** Lista de deviceIds que tienen al menos una lectura de telemetría (para selector de reactor). */
  async getDeviceIds(): Promise<string[]> {
    const rows = await this.prisma.telemetryReading.findMany({
      distinct: ['deviceId'],
      select: { deviceId: true },
      orderBy: { deviceId: 'asc' },
    });
    return rows.map((r) => r.deviceId);
  }
}
