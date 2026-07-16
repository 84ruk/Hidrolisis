import { SkipThrottle } from '@nestjs/throttler';
import {
  Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Req, UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuditService } from '../audit/audit.service';
import { getRequestMetadata } from '../audit/audit.utils';
import type { UserResponse } from '../users/users.service';
import { TenantsService } from './tenants.service';
import { CreateTenantDto, UpdateTenantDto } from './dto/tenant.dto';

@SkipThrottle({ auth: true })
@Controller('tenants')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TenantsController {
  constructor(
    private readonly tenants: TenantsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Roles(Role.SUPERADMIN)
  findAll() {
    return this.tenants.findAll();
  }

  @Get(':id')
  @Roles(Role.SUPERADMIN)
  findOne(@Param('id') id: string) {
    return this.tenants.findOne(id);
  }

  @Post()
  @Roles(Role.SUPERADMIN)
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() dto: CreateTenantDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const tenant = await this.tenants.create(dto);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'tenant.create',
      entity: 'Tenant',
      entityId: tenant.id,
      metadata: { name: tenant.name, slug: tenant.slug },
      ipAddress,
      userAgent,
    });
    return tenant;
  }

  @Patch(':id')
  @Roles(Role.SUPERADMIN)
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateTenantDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const tenant = await this.tenants.update(id, dto);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'tenant.update',
      entity: 'Tenant',
      entityId: id,
      metadata: dto as Record<string, unknown>,
      ipAddress,
      userAgent,
    });
    return tenant;
  }

  /** Asigna un usuario existente a este tenant. */
  @Post(':id/users/:userId')
  @Roles(Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async assignUser(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const result = await this.tenants.assignUser(id, userId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'tenant.user.assign',
      entity: 'User',
      entityId: userId,
      metadata: { tenantId: id },
      ipAddress,
      userAgent,
    });
    return result;
  }

  /** Asigna un dispositivo existente a este tenant. */
  @Post(':id/devices/:deviceId')
  @Roles(Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async assignDevice(
    @Param('id') id: string,
    @Param('deviceId') deviceId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const result = await this.tenants.assignDevice(id, deviceId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'tenant.device.assign',
      entity: 'Device',
      entityId: deviceId,
      metadata: { tenantId: id },
      ipAddress,
      userAgent,
    });
    return result;
  }
}
