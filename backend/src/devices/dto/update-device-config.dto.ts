import { IsInt, IsNumber, IsOptional, Max, Min } from 'class-validator';

export class UpdateDeviceConfigDto {
  // ── Calibración de hardware ────────────────────────────────────────────────

  @IsOptional()
  @IsNumber()
  @Min(10)
  @Max(500)
  shuntOhms?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  adsChannel?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.001)
  @Max(10.0)
  pumpMlPerStep?: number;

  // ── Operación ──────────────────────────────────────────────────────────────

  @IsOptional()
  @IsInt()
  @Min(1_000)
  @Max(60_000)
  telemetryIntervalMs?: number;

  // ── Seguridad operacional ──────────────────────────────────────────────────
  // Nota: el firmware aplica sus propios límites absolutos (safety_limits.h).
  // Estos son los límites que el operador puede configurar dentro de ese rango.

  @IsOptional()
  @IsNumber()
  @Min(60)
  @Max(110)
  safetyTempMaxC?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  pumpMaxPulsesHour?: number;

  // ── Defaults de receta ─────────────────────────────────────────────────────

  @IsOptional()
  @IsNumber()
  @Min(20)
  @Max(80)
  defaultTargetTempC?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.1)
  @Max(13.0)
  defaultPhMin?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.1)
  @Max(13.0)
  defaultPhMax?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(480)
  defaultReactionMin?: number;

  @IsOptional()
  @IsNumber()
  @Min(50)
  @Max(95)
  defaultInactivationTempC?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  defaultInactivationMin?: number;
}
