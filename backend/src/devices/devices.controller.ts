import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { DevicesService } from './devices.service';
import { UpdateDeviceConfigDto } from './dto/update-device-config.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { getRequestMetadata } from '../audit/audit.utils';
import type { UserResponse } from '../users/users.service';

@Controller('devices')
@UseGuards(JwtAuthGuard, RolesGuard)
export class DevicesController {
  constructor(
    private readonly devices: DevicesService,
    private readonly audit: AuditService,
  ) {}

  /** Lista todos los dispositivos registrados con su status computado. */
  @Get()
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  findAll() {
    return this.devices.findAll();
  }

  /** Detalle de un dispositivo por su deviceId (ej: "reactor-001"). */
  @Get(':deviceId')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  findOne(@Param('deviceId') deviceId: string) {
    return this.devices.findOne(deviceId);
  }

  /**
   * Actualiza la configuración del dispositivo.
   * Incrementa configVersion automáticamente.
   * No hace push automático — usar POST /:deviceId/config/push para eso.
   */
  @Patch(':deviceId/config')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  async updateConfig(
    @Param('deviceId') deviceId: string,
    @Body() dto: UpdateDeviceConfigDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const config = await this.devices.updateConfig(deviceId, dto);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.config.update',
      entity: 'Device',
      entityId: deviceId,
      metadata: { configVersion: config.configVersion },
      ipAddress,
      userAgent,
    });
    return config;
  }

  /**
   * Hace push inmediato de la config actual al dispositivo via MQTT.
   * Usa retain=true para que el device la reciba aunque esté offline.
   */
  @Post(':deviceId/config/push')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async pushConfig(
    @Param('deviceId') deviceId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    await this.devices.pushConfig(deviceId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.config.push',
      entity: 'Device',
      entityId: deviceId,
      ipAddress,
      userAgent,
    });
    return { pushed: true, deviceId };
  }

  /**
   * Aprueba un device pendiente (isAllowed=false → true).
   * Crea config por defecto si no tiene y hace push inicial.
   */
  @Post(':deviceId/approve')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async approve(
    @Param('deviceId') deviceId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const device = await this.devices.approve(deviceId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.approve',
      entity: 'Device',
      entityId: deviceId,
      metadata: { isAllowed: device.isAllowed },
      ipAddress,
      userAgent,
    });
    return device;
  }
}
