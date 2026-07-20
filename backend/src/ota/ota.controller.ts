import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuditService } from '../audit/audit.service';
import { getRequestMetadata } from '../audit/audit.utils';
import type { UserResponse } from '../users/users.service';
import { OtaService } from './ota.service';
import { OtaRolloutService } from './ota-rollout.service';
import { OtaRolloutDispatcher } from './ota-rollout.dispatcher';
import { UploadFirmwareDto, CreateOtaRolloutDto, UnblockOtaRolloutDto } from './dto/ota.dto';
import { PrismaService } from '../prisma/prisma.service';
import { assertTenantAccessToDevice } from '../common/utils/reactor-tenant.utils';
import { OTA_STATUS_GATE_SKIPPED } from './ota-deploy-status.machine';
import { rolloutMutationAuditMetadata } from './ota-rollout-audit';

// Tamaño máximo del binario de firmware: 2 MB (suficiente para ESP32 con partición min_spiffs)
const MAX_FIRMWARE_SIZE_BYTES = 2 * 1024 * 1024;

@SkipThrottle({ auth: true })
@Controller('ota')
export class OtaController {
  constructor(
    private readonly ota: OtaService,
    private readonly rollouts: OtaRolloutService,
    private readonly dispatcher: OtaRolloutDispatcher,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  // ── T051 Rollout control plane (antes de rutas :firmwareId) ─────────────────

  @Post('rollouts')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  async createRollout(
    @Body() dto: CreateOtaRolloutDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    if (actor.role === Role.ADMIN && actor.tenantId !== dto.tenantId) {
      throw new BadRequestException('tenant_scope_denied');
    }
    const created = await this.rollouts.create({
      ...dto,
      createdBy: actor.id,
    });
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'ota.rollout.create',
      entity: 'OtaRollout',
      entityId: created.id,
      metadata: rolloutMutationAuditMetadata(created, {
        firmwareId: created.firmwareId,
        targetCount: (created.targetDeviceIds as string[]).length,
      }),
      ipAddress,
      userAgent,
    });
    return created;
  }

  @Get('rollouts/:rolloutId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  async getRollout(@Param('rolloutId') rolloutId: string) {
    return this.rollouts.get(rolloutId);
  }

  @Post('rollouts/:rolloutId/start')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  async startRollout(
    @Param('rolloutId') rolloutId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const updated = await this.rollouts.start(rolloutId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'ota.rollout.start',
      entity: 'OtaRollout',
      entityId: updated.id,
      metadata: rolloutMutationAuditMetadata(updated),
      ipAddress,
      userAgent,
    });
    return updated;
  }

  @Post('rollouts/:rolloutId/pause')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  async pauseRollout(
    @Param('rolloutId') rolloutId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const updated = await this.rollouts.pause(rolloutId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'ota.rollout.pause',
      entity: 'OtaRollout',
      entityId: updated.id,
      metadata: rolloutMutationAuditMetadata(updated),
      ipAddress,
      userAgent,
    });
    return updated;
  }

  @Post('rollouts/:rolloutId/resume')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  async resumeRollout(
    @Param('rolloutId') rolloutId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const updated = await this.rollouts.resume(rolloutId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'ota.rollout.resume',
      entity: 'OtaRollout',
      entityId: updated.id,
      metadata: rolloutMutationAuditMetadata(updated),
      ipAddress,
      userAgent,
    });
    return updated;
  }

  @Post('rollouts/:rolloutId/promote')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  async promoteRollout(
    @Param('rolloutId') rolloutId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const updated = await this.rollouts.promote(rolloutId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'ota.rollout.promote',
      entity: 'OtaRollout',
      entityId: updated.id,
      metadata: rolloutMutationAuditMetadata(updated, {
        currentWave: updated.currentWave,
        maxInFlight: updated.maxInFlight,
      }),
      ipAddress,
      userAgent,
    });
    return updated;
  }

  @Post('rollouts/:rolloutId/cancel')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  async cancelRollout(
    @Param('rolloutId') rolloutId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const updated = await this.rollouts.cancel(rolloutId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'ota.rollout.cancel',
      entity: 'OtaRollout',
      entityId: updated.id,
      metadata: rolloutMutationAuditMetadata(updated),
      ipAddress,
      userAgent,
    });
    return updated;
  }

  @Post('rollouts/:rolloutId/unblock')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  async unblockRollout(
    @Param('rolloutId') rolloutId: string,
    @Body() dto: UnblockOtaRolloutDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const updated = await this.rollouts.unblock(rolloutId, dto);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'ota.rollout.unblock',
      entity: 'OtaRollout',
      entityId: updated.id,
      metadata: rolloutMutationAuditMetadata(updated, {
        target: dto.target,
        reason: dto.reason,
      }),
      ipAddress,
      userAgent,
    });
    return updated;
  }

  /**
   * T052 — Un paso de despacho (lab). Default flag off → `{ outcome: dispatch_disabled }`.
   * Sin cron; sin fan-out masivo hasta revisión de activación.
   */
  @Post('rollouts/:rolloutId/dispatch-next')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN)
  async dispatchNext(
    @Param('rolloutId') rolloutId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const result = await this.dispatcher.dispatchNext(rolloutId);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    if (result.outcome !== 'dispatch_disabled' && result.outcome !== 'noop') {
      await this.audit.log({
        actor,
        action: 'ota.rollout.dispatch',
        entity: 'OtaRollout',
        entityId: rolloutId,
        metadata: {
          rolloutId,
          outcome: result.outcome,
          ...('deviceId' in result ? { deviceId: result.deviceId } : {}),
          ...('updateId' in result ? { updateId: result.updateId } : {}),
          ...('deploymentId' in result
            ? { deploymentId: result.deploymentId }
            : {}),
          ...('claimId' in result ? { claimId: result.claimId } : {}),
          ...('replay' in result ? { replay: result.replay } : {}),
        },
        ipAddress,
        userAgent,
      });
    }
    return result;
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Upload — solo SUPERADMIN puede subir firmwares
  // ──────────────────────────────────────────────────────────────────────────────

  /**
   * Sube un binario de firmware al sistema.
   *
   * Multipart form-data:
   *   - `firmware` (file): binario .bin del ESP32
   *   - `version` (string): versión semver, ej "1.2.0"
   *   - `versionInt` (number): entero para comparación, ej 10200
   *   - `description` (string, opcional): changelog
   *   - `gitCommit` (string, opcional): SHA del commit
   */
  @Post('upload')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN)
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('firmware', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_FIRMWARE_SIZE_BYTES },
      fileFilter: (_req, file, cb) => {
        // Solo aceptar archivos .bin
        if (!file.originalname.endsWith('.bin') && file.mimetype !== 'application/octet-stream') {
          return cb(new BadRequestException('Solo se aceptan archivos .bin'), false);
        }
        cb(null, true);
      },
    }),
  )
  async upload(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadFirmwareDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    if (!file) throw new BadRequestException('Archivo de firmware requerido (campo: firmware)');

    const result = await this.ota.upload(file, dto, actor.id);

    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'firmware.upload',
      entity: 'FirmwareRelease',
      entityId: result.id,
      metadata: { version: result.version, versionInt: result.versionInt, sha256: result.sha256.slice(0, 12) + '...' },
      ipAddress,
      userAgent,
    });

    return result;
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Consultas
  // ──────────────────────────────────────────────────────────────────────────────

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  findAll() {
    return this.ota.findAll();
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  findOne(@Param('id') id: string) {
    return this.ota.findOne(id);
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Delete
  // ──────────────────────────────────────────────────────────────────────────────

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN)
  async deleteRelease(
    @Param('id') id: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    const result = await this.ota.deleteRelease(id);

    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'firmware.delete',
      entity: 'FirmwareRelease',
      entityId: id,
      metadata: { version: result.version },
      ipAddress,
      userAgent,
    });

    return result;
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Deploy — envía trigger OTA a un dispositivo vía MQTT
  // ──────────────────────────────────────────────────────────────────────────────

  /**
   * Inicia el despliegue de un firmware a un dispositivo.
   *
   * El backend:
   *   1. Genera un token de descarga de un solo uso.
   *   2. Publica el trigger MQTT: { updateId, version, versionInt, url, sha256 }
   *
   * El dispositivo descargará el binario autenticado por el token desde GET /ota/download/{token}.
   */
  @Post(':firmwareId/deploy/:deviceId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPERADMIN, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  async deploy(
    @Param('firmwareId') firmwareId: string,
    @Param('deviceId') deviceId: string,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ) {
    await assertTenantAccessToDevice(this.prisma, actor, deviceId);

    const result = await this.ota.deploy(firmwareId, deviceId, actor.id);

    const { ipAddress, userAgent } = getRequestMetadata(req);
    const isGateSkipped = result.status === OTA_STATUS_GATE_SKIPPED;
    await this.audit.log({
      actor,
      action: isGateSkipped
        ? 'firmware.deploy.gate_skipped'
        : 'firmware.deploy',
      entity: 'OtaDeployment',
      entityId: result.deploymentId,
      metadata: {
        firmwareVersion: result.firmwareVersion,
        deviceId,
        updateId: result.updateId,
        status: result.status,
        ...(isGateSkipped && result.detail
          ? { reason: result.detail }
          : {}),
      },
      ipAddress,
      userAgent,
    });

    return result;
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Download — sin JWT, autenticado por token (para ESP32)
  // ──────────────────────────────────────────────────────────────────────────────

  /**
   * Descarga un binario de firmware autenticado por token.
   *
   * Este endpoint es llamado por el ESP32 durante el proceso OTA.
   * No requiere JWT — el token de 64 chars es la credencial.
   * Multiple descargas con el mismo token son permitidas (retry tras corte de red).
   * El token expira tras `OTA_TOKEN_EXPIRY_MINUTES` desde el deploy.
   */
  @Get('download/:token')
  @SkipThrottle() // sin throttle — el ESP32 puede necesitar reintentar sin penalización
  async download(
    @Param('token') token: string,
    @Res() res: Response,
  ) {
    const { stream, filename, size, sha256 } = await this.ota.getDownloadStream(token);

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', size.toString());
    // El ESP32 puede usar este header para verificar el SHA256 pre-descarga
    res.setHeader('X-Firmware-Sha256', sha256);

    stream.pipe(res);
  }
}
