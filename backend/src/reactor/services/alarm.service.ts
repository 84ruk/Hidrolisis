import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../prisma/prisma.service';
import { MQTT_EVENTS, AlarmPayload } from '../../mqtt/mqtt.types';
import { ReactorGateway } from '../reactor.gateway';
import { resolveTenantIdForDevice } from '../../common/utils/resolve-device-tenant';
import {
  assertTenantAccessToDevice,
  resolveDeviceIdInFilter,
} from '../../common/utils/reactor-tenant.utils';
import type { UserResponse } from '../../users/users.service';

@Injectable()
export class AlarmService {
  private readonly logger = new Logger(AlarmService.name);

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

    try {
      const tenantId = await resolveTenantIdForDevice(this.prisma, payload.deviceId);
      this.gateway.emitAlarm(alarm, tenantId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to emit alarm ${alarm.id} via WebSocket: ${msg}`);
    }
  }

  async getActive(deviceId?: string, tenantFilter?: string, actor?: UserResponse) {
    if (actor && deviceId) {
      await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    }

    const deviceInFilter = await resolveDeviceIdInFilter(this.prisma, tenantFilter);

    return this.prisma.reactorAlarm.findMany({
      where: {
        resolvedAt: null,
        ...deviceInFilter,
        ...(deviceId && { deviceId }),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async resolve(id: string, actor: UserResponse) {
    const alarm = await this.prisma.reactorAlarm.findUnique({ where: { id } });
    if (!alarm) throw new NotFoundException(`Alarm ${id} not found`);
    await assertTenantAccessToDevice(this.prisma, actor, alarm.deviceId);
    if (alarm.resolvedAt) throw new BadRequestException(`Alarm ${id} is already resolved`);

    return this.prisma.reactorAlarm.update({
      where: { id },
      data: { resolvedAt: new Date() },
    });
  }
}
