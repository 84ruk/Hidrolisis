import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../prisma/prisma.service';
import { MQTT_EVENTS, AlarmPayload } from '../../mqtt/mqtt.types';
import { ReactorGateway } from '../reactor.gateway';

@Injectable()
export class AlarmService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: ReactorGateway,
  ) {}

  @OnEvent(MQTT_EVENTS.ALARM)
  async handleAlarm(payload: AlarmPayload): Promise<void> {
    const alarm = await this.prisma.reactorAlarm.create({
      data: {
        deviceId: payload.deviceId,
        lotId: payload.lotId ?? null,
        type: payload.type ?? 'GENERIC',
        severity: payload.severity ?? 'WARNING',
        message: payload.message,
        createdAt: payload.timestamp ? new Date(payload.timestamp) : new Date(),
      },
    });
    this.gateway.emitAlarm(alarm);
  }

  async getActive(deviceId?: string) {
    return this.prisma.reactorAlarm.findMany({
      where: {
        resolvedAt: null,
        ...(deviceId && { deviceId }),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async resolve(id: string) {
    const alarm = await this.prisma.reactorAlarm.findUnique({ where: { id } });
    if (!alarm) throw new NotFoundException(`Alarm ${id} not found`);
    if (alarm.resolvedAt) throw new BadRequestException(`Alarm ${id} is already resolved`);

    return this.prisma.reactorAlarm.update({
      where: { id },
      data: { resolvedAt: new Date() },
    });
  }
}
