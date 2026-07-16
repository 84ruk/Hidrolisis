import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { OtaDeployStatus } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { createReadStream, existsSync } from 'fs';
import { mkdir, unlink, writeFile } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { MqttService } from '../mqtt/mqtt.service';
import { MQTT_EVENTS, OtaStatusPayload } from '../mqtt/mqtt.types';
import { UploadFirmwareDto } from './dto/ota.dto';
import type { ReadStream } from 'fs';

@Injectable()
export class OtaService {
  private readonly logger = new Logger(OtaService.name);
  private readonly storagePath: string;
  private readonly baseUrl: string;
  private readonly tokenExpiryMinutes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mqtt: MqttService,
    private readonly config: ConfigService,
  ) {
    this.storagePath =
      this.config.get<string>('ota.storagePath') ?? join(process.cwd(), 'ota-uploads');
    this.baseUrl           = this.config.get<string>('ota.baseUrl')!;
    this.tokenExpiryMinutes = this.config.get<number>('ota.tokenExpiryMinutes') ?? 60;
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Upload
  // ──────────────────────────────────────────────────────────────────────────────

  /**
   * Guarda un binario de firmware en disco y crea el registro en BD.
   *
   * Flujo:
   *   1. Validar que la versión no exista.
   *   2. Calcular SHA256 del buffer recibido (ya en memoria vía multer).
   *   3. Crear registro en BD (obtener id).
   *   4. Escribir archivo en {storagePath}/{id}.bin.
   *
   * Si el paso 4 falla, el registro en BD se elimina (rollback manual).
   */
  async upload(
    file: Express.Multer.File,
    dto: UploadFirmwareDto,
    createdBy?: string,
  ) {
    const existing = await this.prisma.firmwareRelease.findUnique({
      where: { version: dto.version },
    });
    if (existing) {
      throw new ConflictException(`La versión "${dto.version}" ya existe en el sistema`);
    }

    // SHA256 del binario recibido
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');

    await mkdir(this.storagePath, { recursive: true });

    const release = await this.prisma.firmwareRelease.create({
      data: {
        version:    dto.version,
        versionInt: dto.versionInt,
        description: dto.description,
        gitCommit:  dto.gitCommit,
        filePath:   '',            // se actualiza tras escribir el archivo
        fileSize:   file.size,
        sha256,
        createdBy,
        buildDate:  new Date(),
      },
    });

    const filename = `${release.id}.bin`;
    const fullPath = join(this.storagePath, filename);

    try {
      await writeFile(fullPath, file.buffer);
    } catch (err) {
      // Rollback: eliminar el registro de BD si la escritura falla
      await this.prisma.firmwareRelease.delete({ where: { id: release.id } }).catch(() => {});
      this.logger.error(`Error escribiendo firmware ${release.id}: ${err}`);
      throw new BadRequestException('No se pudo almacenar el archivo de firmware');
    }

    // Actualizar filePath con el nombre del archivo (sin ruta absoluta)
    await this.prisma.firmwareRelease.update({
      where: { id: release.id },
      data: { filePath: filename },
    });

    this.logger.log(
      `Firmware v${dto.version} (id: ${release.id}) subido — ${file.size} bytes sha256: ${sha256.slice(0, 12)}...`,
    );

    return {
      id: release.id,
      version: release.version,
      versionInt: release.versionInt,
      sha256,
      sizeBytes: file.size,
      description: dto.description,
      createdAt: release.createdAt,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Consultas
  // ──────────────────────────────────────────────────────────────────────────────

  findAll() {
    return this.prisma.firmwareRelease.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, version: true, versionInt: true, description: true,
        sha256: true, fileSize: true, isStable: true, isDeprecated: true,
        gitCommit: true, buildDate: true, targetBoard: true, createdAt: true, createdBy: true,
        _count: { select: { deployments: true } },
      },
    });
  }

  async findOne(id: string) {
    const release = await this.prisma.firmwareRelease.findUnique({
      where: { id },
      select: {
        id: true, version: true, versionInt: true, description: true,
        sha256: true, fileSize: true, isStable: true, isDeprecated: true,
        gitCommit: true, buildDate: true, targetBoard: true, createdAt: true, createdBy: true,
        _count: { select: { deployments: true } },
      },
    });
    if (!release) throw new NotFoundException(`Firmware ${id} no encontrado`);
    return release;
  }

  async deleteRelease(id: string) {
    const release = await this.prisma.firmwareRelease.findUnique({
      where: { id },
      select: { id: true, version: true, filePath: true, _count: { select: { deployments: true } } },
    });
    if (!release) throw new NotFoundException(`Firmware ${id} no encontrado`);

    // No permitir eliminar si tiene despliegues activos o pendientes
    const activeDeploys = await this.prisma.otaDeployment.count({
      where: { firmwareId: id, status: { in: ['PENDING', 'DOWNLOADING', 'VERIFYING', 'APPLYING'] } },
    });
    if (activeDeploys > 0) {
      throw new BadRequestException(
        `No se puede eliminar: hay ${activeDeploys} despliegue(s) activo(s) para este firmware`,
      );
    }

    await this.prisma.firmwareRelease.delete({ where: { id } });

    // Eliminar archivo de disco (best-effort)
    if (release.filePath) {
      const fullPath = join(this.storagePath, release.filePath);
      await unlink(fullPath).catch((err) => {
        this.logger.warn(
          `No se pudo eliminar el archivo ${fullPath}: ${err instanceof Error ? err.message : err}`,
        );
      });
    }

    this.logger.log(`Firmware v${release.version} (id: ${id}) eliminado`);
    return { id, version: release.version, deleted: true };
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Deploy
  // ──────────────────────────────────────────────────────────────────────────────

  /**
   * Crea un deployment OTA para un dispositivo y le envía el trigger MQTT.
   *
   * Flujo:
   *   1. Validar firmware y device existen.
   *   2. Generar token de descarga (32 bytes hex) y almacenar su SHA256.
   *   3. Crear registro OtaDeployment.
   *   4. Publicar trigger MQTT con URL de descarga y SHA256 del binario.
   *
   * El token se devuelve al caller solo en esta respuesta — no se puede recuperar después.
   */
  async deploy(firmwareId: string, deviceId: string, actorId?: string) {
    const firmware = await this.prisma.firmwareRelease.findUnique({
      where: { id: firmwareId },
      select: { id: true, version: true, versionInt: true, sha256: true },
    });
    if (!firmware) throw new NotFoundException(`Firmware ${firmwareId} no encontrado`);

    const device = await this.prisma.device.findUnique({
      where: { deviceId },
      select: { deviceId: true, isAllowed: true },
    });
    if (!device) throw new NotFoundException(`Device ${deviceId} no encontrado`);
    if (!device.isAllowed) {
      throw new BadRequestException('El dispositivo debe estar aprobado para recibir OTA');
    }

    // Generar token de descarga
    const plainToken = randomBytes(32).toString('hex');
    const tokenHash  = createHash('sha256').update(plainToken).digest('hex');
    const tokenExpiresAt = new Date(Date.now() + this.tokenExpiryMinutes * 60_000);

    const deployment = await this.prisma.otaDeployment.create({
      data: {
        firmwareId,
        deviceId,
        downloadTokenHash: tokenHash,
        tokenExpiresAt,
        status: OtaDeployStatus.PENDING,
      },
      select: { id: true, updateId: true, deployedAt: true, tokenExpiresAt: true },
    });

    // Construir URL de descarga
    const downloadUrl = `${this.baseUrl}/ota/download/${plainToken}`;

    // Publicar trigger MQTT (QoS 1, not retained)
    const triggerPayload = JSON.stringify({
      updateId:   deployment.updateId,
      version:    firmware.version,
      versionInt: firmware.versionInt,
      url:        downloadUrl,
      sha256:     firmware.sha256,
    });
    this.mqtt.publish(`reactor/${deviceId}/ota/trigger`, triggerPayload, { qos: 1 });

    this.logger.log(
      `OTA deploy iniciado — firmware v${firmware.version} → device "${deviceId}" (updateId: ${deployment.updateId})`,
    );

    return {
      deploymentId: deployment.id,
      updateId:     deployment.updateId,
      firmwareVersion: firmware.version,
      deviceId,
      tokenExpiresAt: deployment.tokenExpiresAt,
      deployedAt: deployment.deployedAt,
      // downloadToken: se incluye aquí para que el operador pueda monitorear la URL si necesita
      // NO lo registramos en auditoría — el token es sensible.
    };
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // Download (autenticado por token)
  // ──────────────────────────────────────────────────────────────────────────────

  /**
   * Valida el token de descarga y devuelve el stream del archivo de firmware.
   *
   * El token se valida comparando su SHA256 con el almacenado en BD.
   * Multiple descargas con el mismo token son permitidas (retry tras corte).
   * El token expira en `tokenExpiresAt`.
   */
  async getDownloadStream(
    token: string,
  ): Promise<{ stream: ReadStream; filename: string; size: number; sha256: string }> {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const now = new Date();

    const deployment = await this.prisma.otaDeployment.findFirst({
      where: {
        downloadTokenHash: tokenHash,
        tokenExpiresAt: { gt: now },
      },
      include: {
        firmware: { select: { filePath: true, fileSize: true, sha256: true, version: true } },
      },
    });

    if (!deployment) {
      this.logger.warn(`Intento de descarga OTA con token inválido o expirado`);
      throw new UnauthorizedException('Token de descarga inválido o expirado');
    }

    const fullPath = join(this.storagePath, deployment.firmware.filePath);
    if (!existsSync(fullPath)) {
      this.logger.error(`Archivo OTA no encontrado en disco: ${fullPath}`);
      throw new NotFoundException('Archivo de firmware no disponible');
    }

    const filename = `firmware-${deployment.firmware.version}.bin`;

    this.logger.log(
      `Descarga OTA iniciada — ${filename} → device "${deployment.deviceId}" (updateId: ${deployment.updateId})`,
    );

    return {
      stream:   createReadStream(fullPath),
      filename,
      size:     deployment.firmware.fileSize,
      sha256:   deployment.firmware.sha256,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────────
  // OTA status update (vía MQTT)
  // ──────────────────────────────────────────────────────────────────────────────

  @OnEvent(MQTT_EVENTS.OTA_STATUS)
  async handleOtaStatus(payload: OtaStatusPayload): Promise<void> {
    const { updateId, status, deviceId, detail } = payload;

    // Buscar el deployment por updateId
    const deployment = await this.prisma.otaDeployment.findUnique({
      where: { updateId },
      select: { id: true, status: true, firmwareId: true },
    });

    if (!deployment) {
      this.logger.warn(
        `OTA status recibido para updateId desconocido: "${updateId}" device="${deviceId}"`,
      );
      return;
    }

    const terminalStatuses: OtaDeployStatus[] = [
      OtaDeployStatus.SUCCESS,
      OtaDeployStatus.ERROR,
      OtaDeployStatus.SKIPPED,
    ];

    // No sobrescribir estados terminales
    if (terminalStatuses.includes(deployment.status)) {
      this.logger.verbose(
        `OTA status "${status}" ignorado — deployment ${updateId} ya está en estado terminal "${deployment.status}"`,
      );
      return;
    }

    const newStatus = this.mapOtaStatus(status);
    const isTerminal = terminalStatuses.includes(newStatus);

    await this.prisma.otaDeployment.update({
      where: { id: deployment.id },
      data: {
        status:      newStatus,
        detail:      detail ?? null,
        completedAt: isTerminal ? new Date() : undefined,
      },
    });

    // Si el OTA fue exitoso, actualizar el device
    if (newStatus === OtaDeployStatus.SUCCESS) {
      const firmware = await this.prisma.firmwareRelease.findUnique({
        where: { id: deployment.firmwareId },
        select: { version: true },
      });
      if (firmware) {
        await this.prisma.device.update({
          where: { deviceId },
          data: {
            appliedFirmwareVersion: firmware.version,
            lastOtaAt: new Date(),
            otaFailureCount: 0,
          },
        });
      }
    } else if (newStatus === OtaDeployStatus.ERROR) {
      await this.prisma.device.update({
        where: { deviceId },
        data: { otaFailureCount: { increment: 1 } },
      });
    }

    this.logger.log(
      `OTA status actualizado — device="${deviceId}" updateId="${updateId}" status="${newStatus}"${detail ? ` detail="${detail}"` : ''}`,
    );
  }

  private mapOtaStatus(raw: string): OtaDeployStatus {
    const map: Record<string, OtaDeployStatus> = {
      downloading: OtaDeployStatus.DOWNLOADING,
      verifying:   OtaDeployStatus.VERIFYING,
      applying:    OtaDeployStatus.APPLYING,
      rebooting:   OtaDeployStatus.APPLYING, // rebooting → todavía en APPLYING hasta recibir heartbeat
      success:     OtaDeployStatus.SUCCESS,
      error:       OtaDeployStatus.ERROR,
      skipped:     OtaDeployStatus.SKIPPED,
    };
    return map[raw.toLowerCase()] ?? OtaDeployStatus.ERROR;
  }
}
