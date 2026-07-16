import { SkipThrottle } from '@nestjs/throttler';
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
import { RegisterDeviceDto } from './dto/register-device.dto';
import { GenerateProvisioningCodeDto } from './dto/generate-provisioning-code.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { getRequestMetadata } from '../audit/audit.utils';
import type { UserResponse } from '../users/users.service';
import { resolveTenantFilter } from '../common/utils/tenant.utils';
import {
  assertTenantAccessToDevice,
} from '../common/utils/reactor-tenant.utils';
import { PrismaService } from '../prisma/prisma.service';

@SkipThrottle({ auth: true })
@Controller('devices')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class DevicesController {
  constructor(
    private readonly devices: DevicesService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  /** Lista todos los dispositivos registrados con su status computado. */
  @Get()
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  findAll(@CurrentUser() actor: UserResponse) {
    return this.devices.findAll(resolveTenantFilter(actor));
  }

  /**
   * Registra un dispositivo manualmente antes de que envíe su primer heartbeat.
   * Útil para pre-registrar el dispositivo y luego generar su código de provisioning.
   */
  @Post()
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @HttpCode(HttpStatus.CREATED)
  async register(
    @Body() dto: RegisterDeviceDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const device = await this.devices.registerDevice(dto, resolveTenantFilter(actor));
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.register',
      entity: 'Device',
      entityId: dto.deviceId,
      metadata: { label: dto.label ?? null },
      ipAddress,
      userAgent,
    });
    return device;
  }

  /** Detalle de un dispositivo por su deviceId (ej: "reactor-001"). */
  @Get(':deviceId')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  findOne(@Param('deviceId') deviceId: string, @CurrentUser() actor: UserResponse) {
    return this.devices.findOne(deviceId, resolveTenantFilter(actor));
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
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    const config = await this.devices.updateConfig(deviceId, dto);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.config.update',
      entity: 'Device',
      entityId: deviceId,
      metadata: {
        configVersion: config.configVersion,
        sensorMode: config.sensorMode,
        precheckTicks: config.precheckTicks,
      },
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
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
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
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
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

  /**
   * Genera y rota credenciales MQTT del dispositivo.
   * Devuelve el secreto en claro una sola vez.
   */
  @Post(':deviceId/credentials/rotate')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async rotateCredentials(
    @Param('deviceId') deviceId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    const result = await this.devices.rotateCredentials(deviceId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.credentials.rotate',
      entity: 'Device',
      entityId: deviceId,
      metadata: { rotatedAt: result.rotatedAt.toISOString() },
      ipAddress,
      userAgent,
    });
    return result;
  }

  /**
   * Genera un código de provisioning de un solo uso para el dispositivo.
   * El dispositivo lo intercambia por credenciales MQTT llamando a POST /provision.
   * Si ya existe un código activo, se invalida y se genera uno nuevo.
   */
  @Post(':deviceId/provision/generate')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async generateProvisioningCode(
    @Param('deviceId') deviceId: string,
    @Body() dto: GenerateProvisioningCodeDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    const result = await this.devices.generateProvisioningCode(deviceId, dto.boundMac);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.provision.code.generated',
      entity: 'Device',
      entityId: deviceId,
      metadata: {
        expiresAt: result.expiresAt.toISOString(),
        // Registrar si se usó MAC binding para diagnóstico. El MAC no es secreto.
        boundMac: result.boundMac ?? null,
      },
      ipAddress,
      userAgent,
    });
    return {
      deviceId: result.deviceId,
      code: result.code,
      expiresAt: result.expiresAt.toISOString(),
      boundMac: result.boundMac ?? null,
    };
  }

  /**
   * Rota las credenciales MQTT del dispositivo con handover graceful (F4-B).
   *
   * Flujo:
   *   1. Genera nuevo password y lo publica al device via MQTT (QoS 1, no retain).
   *   2. Espera ACK del device (default: 30 s).
   *   3. Si ACK recibido → actualiza EMQX + BD.
   *   4. Si timeout → no modifica nada, las credenciales antiguas siguen vigentes.
   *
   * El device debe estar ONLINE para que el handover sea exitoso.
   * Si está OFFLINE, usar este endpoint de todas formas: la rotación fallará con timeout
   * y las credenciales antiguas permanecerán activas hasta el próximo reintento.
   */
  @Post(':deviceId/rotate-credentials')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async rotateCredentialsGraceful(
    @Param('deviceId') deviceId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    const result = await this.devices.rotateCredentialsWithHandover(deviceId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.credentials.rotated',
      entity: 'Device',
      entityId: deviceId,
      metadata: {
        rotationId: result.rotationId,
        success:    result.success,
        reason:     result.reason ?? null,
      },
      ipAddress,
      userAgent,
    });
    return result;
  }

  /**
   * Revoca el acceso del dispositivo y limpia credenciales.
   */
  @Post(':deviceId/revoke')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async revoke(
    @Param('deviceId') deviceId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    const device = await this.devices.revokeDevice(deviceId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.revoke',
      entity: 'Device',
      entityId: deviceId,
      metadata: { isAllowed: device.isAllowed },
      ipAddress,
      userAgent,
    });
    return device;
  }
}
