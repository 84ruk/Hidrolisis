import { SkipThrottle } from '@nestjs/throttler';
import {
  Body, Controller, Get, Param, Patch, Post, Query, UseGuards, Req,
} from '@nestjs/common';
import type { Request } from 'express';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Role } from '@prisma/client';
import { resolveTenantFilter } from '../../common/utils/tenant.utils';
import {
  assertTenantAccessToDevice,
  resolveReactorTenantFilter,
} from '../../common/utils/reactor-tenant.utils';
import { PrismaService } from '../../prisma/prisma.service';
import { LotService } from '../services/lot.service';
import { TelemetryService } from '../services/telemetry.service';
import { AlarmService } from '../services/alarm.service';
import { MqttService } from '../../mqtt/mqtt.service';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../audit/audit.service';
import { getRequestMetadata } from '../../audit/audit.utils';
import type { UserResponse } from '../../users/users.service';
import {
  CreateLotDto, CreateRecipeDto, LotQueryDto, SendCommandDto,
  TelemetryQueryDto, UpdateLotStatusDto, UpdateRecipeDto,
} from '../dto/reactor.dto';

@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@SkipThrottle({ auth: true })
@Controller('reactor')
export class ReactorController {
  constructor(
    private readonly lots: LotService,
    private readonly telemetry: TelemetryService,
    private readonly alarms: AlarmService,
    private readonly mqtt: MqttService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  // ── Recipes ──────────────────────────────────────────────

  @Post('recipes')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  async createRecipe(
    @Body() dto: CreateRecipeDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const recipe = await this.lots.createRecipe(dto, resolveTenantFilter(actor));
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'reactor.recipe.create',
      entity: 'ReactorRecipe',
      entityId: recipe.id,
      metadata: { name: recipe.name, version: recipe.version },
      ipAddress,
      userAgent,
    });
    return recipe;
  }

  @Get('recipes')
  @Roles(Role.USER, Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  findRecipes(@CurrentUser() actor: UserResponse) {
    return this.lots.findAllRecipes(resolveTenantFilter(actor));
  }

  @Get('recipes/:id')
  @Roles(Role.USER, Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  findOneRecipe(@Param('id') id: string, @CurrentUser() actor: UserResponse) {
    return this.lots.findOneRecipe(id, resolveTenantFilter(actor));
  }

  @Patch('recipes/:id')
  @Roles(Role.ADMIN, Role.SUPERADMIN)
  async updateRecipe(
    @Param('id') id: string,
    @Body() dto: UpdateRecipeDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const recipe = await this.lots.updateRecipe(id, dto, resolveTenantFilter(actor));
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'reactor.recipe.update',
      entity: 'ReactorRecipe',
      entityId: recipe.id,
      metadata: { baseId: recipe.baseId, version: recipe.version },
      ipAddress,
      userAgent,
    });
    return recipe;
  }

  @Get('recipes/:id/history')
  @Roles(Role.USER, Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  recipeHistory(@Param('id') id: string, @CurrentUser() actor: UserResponse) {
    return this.lots.findRecipeHistory(id, resolveReactorTenantFilter(actor));
  }

  // ── Lots ─────────────────────────────────────────────────

  @Post('lots')
  @Roles(Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  async createLot(
    @Body() dto: CreateLotDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const lot = await this.lots.createLot(dto, resolveTenantFilter(actor));
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'reactor.lot.create',
      entity: 'ReactorLot',
      entityId: lot.id,
      metadata: { recipeId: lot.recipeId, status: lot.status },
      ipAddress,
      userAgent,
    });
    return lot;
  }

  @Get('stats')
  @Roles(Role.USER, Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  getStats(@CurrentUser() actor: UserResponse) {
    return this.lots.getStats(resolveTenantFilter(actor));
  }

  @Get('lots')
  @Roles(Role.USER, Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  findLots(@Query() query: LotQueryDto, @CurrentUser() actor: UserResponse) {
    return this.lots.findAllLots(query, resolveTenantFilter(actor));
  }

  @Get('lots/:id')
  @Roles(Role.USER, Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  findOneLot(@Param('id') id: string, @CurrentUser() actor: UserResponse) {
    return this.lots.findOneLot(id, resolveTenantFilter(actor));
  }

  @Patch('lots/:id/status')
  @Roles(Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  async updateLotStatus(
    @Param('id') id: string,
    @Body() dto: UpdateLotStatusDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const lot = await this.lots.updateLotStatus(id, dto, resolveTenantFilter(actor));
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'reactor.lot.status.update',
      entity: 'ReactorLot',
      entityId: lot.id,
      metadata: { status: lot.status },
      ipAddress,
      userAgent,
    });
    return lot;
  }

  // ── Devices & Telemetry ───────────────────────────────────

  @Get('devices')
  @Roles(Role.USER, Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  getDevices(@CurrentUser() actor: UserResponse) {
    return this.telemetry.getDeviceIds(resolveReactorTenantFilter(actor));
  }

  @Get('telemetry')
  @Roles(Role.USER, Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  getTelemetry(@Query() query: TelemetryQueryDto, @CurrentUser() actor: UserResponse) {
    const tenantFilter = resolveReactorTenantFilter(actor);
    return this.telemetry.getLatest(
      {
        lotId: query.lotId,
        deviceId: query.deviceId,
        limit: query.limit,
      },
      tenantFilter,
      actor,
    );
  }

  // ── Alarms ────────────────────────────────────────────────

  @Get('alarms')
  @Roles(Role.USER, Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  getAlarms(@Query('deviceId') deviceId: string | undefined, @CurrentUser() actor: UserResponse) {
    return this.alarms.getActive(deviceId, resolveReactorTenantFilter(actor), actor);
  }

  @Patch('alarms/:id/resolve')
  @Roles(Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  async resolveAlarm(
    @Param('id') id: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const alarm = await this.alarms.resolve(id, actor);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'reactor.alarm.resolve',
      entity: 'ReactorAlarm',
      entityId: alarm.id,
      metadata: { deviceId: alarm.deviceId, lotId: alarm.lotId },
      ipAddress,
      userAgent,
    });
    return alarm;
  }

  // ── Commands ──────────────────────────────────────────────

  @Post('command')
  @Roles(Role.OPERATOR, Role.ADMIN, Role.SUPERADMIN)
  async sendCommand(
    @Body() dto: SendCommandDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, dto.deviceId);
    // Firmware espera comandos en MAYÚSCULAS (START/STOP/EMERGENCY_STOP).
    const command = dto.command.toUpperCase();
    const topic = `reactor/${dto.deviceId}/command`;
    this.mqtt.publish(topic, JSON.stringify({ command, ...(dto.payload ?? {}) }));
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'reactor.command.send',
      entity: 'Device',
      entityId: dto.deviceId,
      metadata: { command },
      ipAddress,
      userAgent,
    });
    return { sent: true, topic, command };
  }
}
