import {
  Body, Controller, Get, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { LotService } from '../services/lot.service';
import { TelemetryService } from '../services/telemetry.service';
import { AlarmService } from '../services/alarm.service';
import { MqttService } from '../../mqtt/mqtt.service';
import { ConfigService } from '@nestjs/config';
import {
  CreateLotDto, CreateRecipeDto, SendCommandDto,
  TelemetryQueryDto, UpdateLotStatusDto, UpdateRecipeDto,
} from '../dto/reactor.dto';

@UseGuards(JwtAuthGuard)
@Controller('reactor')
export class ReactorController {
  constructor(
    private readonly lots: LotService,
    private readonly telemetry: TelemetryService,
    private readonly alarms: AlarmService,
    private readonly mqtt: MqttService,
    private readonly config: ConfigService,
  ) {}

  // ── Recipes ──────────────────────────────────────────────

  @Post('recipes')
  createRecipe(@Body() dto: CreateRecipeDto) {
    return this.lots.createRecipe(dto);
  }

  @Get('recipes')
  findRecipes() {
    return this.lots.findAllRecipes();
  }

  @Get('recipes/:id')
  findOneRecipe(@Param('id') id: string) {
    return this.lots.findOneRecipe(id);
  }

  @Patch('recipes/:id')
  updateRecipe(@Param('id') id: string, @Body() dto: UpdateRecipeDto) {
    return this.lots.updateRecipe(id, dto);
  }

  @Get('recipes/:id/history')
  recipeHistory(@Param('id') id: string) {
    return this.lots.findRecipeHistory(id);
  }

  // ── Lots ─────────────────────────────────────────────────

  @Post('lots')
  createLot(@Body() dto: CreateLotDto) {
    return this.lots.createLot(dto);
  }

  @Get('lots')
  findLots() {
    return this.lots.findAllLots();
  }

  @Get('lots/:id')
  findOneLot(@Param('id') id: string) {
    return this.lots.findOneLot(id);
  }

  @Patch('lots/:id/status')
  updateLotStatus(@Param('id') id: string, @Body() dto: UpdateLotStatusDto) {
    return this.lots.updateLotStatus(id, dto);
  }

  // ── Devices & Telemetry ───────────────────────────────────

  @Get('devices')
  getDevices() {
    return this.telemetry.getDeviceIds();
  }

  @Get('telemetry')
  getTelemetry(@Query() query: TelemetryQueryDto) {
    return this.telemetry.getLatest({
      lotId: query.lotId,
      deviceId: query.deviceId,
      limit: query.limit,
    });
  }

  // ── Alarms ────────────────────────────────────────────────

  @Get('alarms')
  getAlarms(@Query('deviceId') deviceId?: string) {
    return this.alarms.getActive(deviceId);
  }

  @Patch('alarms/:id/resolve')
  resolveAlarm(@Param('id') id: string) {
    return this.alarms.resolve(id);
  }

  // ── Commands ──────────────────────────────────────────────

  @Post('command')
  sendCommand(@Body() dto: SendCommandDto) {
    const topic = `reactor/${dto.deviceId}/command`;
    this.mqtt.publish(topic, { command: dto.command, ...(dto.payload ?? {}) });
    return { sent: true, topic, command: dto.command };
  }
}
