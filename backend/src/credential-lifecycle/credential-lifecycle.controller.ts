import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { SkipThrottle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { UserResponse } from '../users/users.service';
import { PrismaService } from '../prisma/prisma.service';
import { assertTenantAccessToDevice } from '../common/utils/reactor-tenant.utils';
import { AuditService } from '../audit/audit.service';
import { getRequestMetadata } from '../audit/audit.utils';
import { CredentialLifecycleService } from './credential-lifecycle.service';

/**
 * API HTTP del credential lifecycle F4.
 * Nunca devuelve secret ni hash.
 */
@SkipThrottle({ auth: true })
@Controller('devices/:deviceId/credentials/lifecycle')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
export class CredentialLifecycleController {
  constructor(
    private readonly lifecycle: CredentialLifecycleService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Post('start')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async start(
    @Param('deviceId') deviceId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    const view = await this.lifecycle.start(deviceId, actor.id);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.credentials.lifecycle.start',
      entity: 'Device',
      entityId: deviceId,
      metadata: {
        rotationId: view.rotationId,
        status: view.status,
        resumed: view.resumed,
      },
      ipAddress,
      userAgent,
    });
    return {
      rotationId: view.rotationId,
      status: view.status,
      resumed: view.resumed,
      preparePublishedAt: view.preparePublishedAt,
      createdAt: view.createdAt,
    };
  }

  @Get()
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  async statusActive(
    @Param('deviceId') deviceId: string,
    @CurrentUser() actor: UserResponse,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    return this.lifecycle.getStatus(deviceId);
  }

  @Get(':rotationId')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  async statusById(
    @Param('deviceId') deviceId: string,
    @Param('rotationId') rotationId: string,
    @CurrentUser() actor: UserResponse,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    return this.lifecycle.getStatus(deviceId, rotationId);
  }

  @Post('abort')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async abortActive(
    @Param('deviceId') deviceId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    const result = await this.lifecycle.abort(deviceId, undefined, 'operator_abort');
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.credentials.lifecycle.abort',
      entity: 'Device',
      entityId: deviceId,
      metadata: {
        rotationId: result.rotationId,
        status: result.status,
      },
      ipAddress,
      userAgent,
    });
    return result;
  }

  @Post(':rotationId/abort')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  async abortById(
    @Param('deviceId') deviceId: string,
    @Param('rotationId') rotationId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);
    const result = await this.lifecycle.abort(deviceId, rotationId, 'operator_abort');
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'device.credentials.lifecycle.abort',
      entity: 'Device',
      entityId: deviceId,
      metadata: {
        rotationId: result.rotationId,
        status: result.status,
      },
      ipAddress,
      userAgent,
    });
    return result;
  }
}
