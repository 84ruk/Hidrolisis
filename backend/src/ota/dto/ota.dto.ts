import { IsInt, IsOptional, IsString, Matches, Max, Min, IsArray, ArrayMinSize, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';

/**
 * Campos de texto que acompañan al binario en POST /ota/upload (multipart).
 * El archivo en sí llega como `file` en el form-data.
 */
export class UploadFirmwareDto {
  /** Versión semver: "1.2.3". Debe ser única en el sistema. */
  @IsString()
  @Matches(/^\d+\.\d+\.\d+$/, { message: 'version debe tener formato semver (ej: 1.2.0)' })
  version!: string;

  /**
   * Versión como entero para comparación en firmware: major*10000 + minor*100 + patch.
   * Ej: "1.2.3" → 10203. Usado por el ESP32 para el check anti-downgrade.
   */
  @Transform(({ value }) => parseInt(value, 10))
  @IsInt()
  @Min(1)
  @Max(999_99_99) // 999.99.99
  versionInt!: number;

  /** Descripción del cambio / changelog (opcional). */
  @IsOptional()
  @IsString()
  description?: string;

  /** SHA del commit de git para trazabilidad (opcional). */
  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-f]{7,40}$/, { message: 'gitCommit debe ser un SHA hex de 7-40 caracteres' })
  gitCommit?: string;
}

/**
 * Body de POST /ota/:firmwareId/deploy/:deviceId
 * Por ahora sin campos adicionales — la info viene de los URL params.
 * Se puede extender con `scheduledAt` para deploys diferidos.
 */
export class DeployFirmwareDto {
  // Actualmente sin campos requeridos; se extiende en versiones futuras.
}

/** T051 — crear rollout canary (DRAFT); sin triggers MQTT. */
export class CreateOtaRolloutDto {
  /** Obligatorio — nunca omitir / null (SUPERADMIN elige tenant). */
  @IsString()
  @MinLength(1)
  tenantId!: string;

  @IsString()
  @MinLength(1)
  firmwareId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  targetDeviceIds!: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  w0DeviceIds?: string[];

  @IsOptional()
  @IsString()
  @Matches(/^(canary|stable)$/)
  channel?: string;
}

export class UnblockOtaRolloutDto {
  @IsString()
  @Matches(/^(PAUSED|RUNNING)$/)
  target!: 'PAUSED' | 'RUNNING';

  @IsString()
  @MinLength(1)
  reason!: string;
}
