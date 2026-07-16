import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';
import { IsLessThan } from '../../common/validators/is-less-than.validator';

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

  @IsOptional()
  @IsNumber()
  @Min(-50)
  @Max(200)
  @IsLessThan('tempRangeMax', { message: 'tempRangeMin must be less than tempRangeMax' })
  tempRangeMin?: number;

  @IsOptional()
  @IsNumber()
  @Min(-50)
  @Max(200)
  tempRangeMax?: number;

  // ── Operación ──────────────────────────────────────────────────────────────

  @IsOptional()
  @IsInt()
  @Min(1_000)
  @Max(60_000)
  telemetryIntervalMs?: number;

  /**
   * REQUIRED — sensores obligatorios (default, prod).
   * COMMISSIONING — permite proceso sin sensores (banco/demo); por dispositivo.
   */
  @IsOptional()
  @IsString()
  @IsIn(['REQUIRED', 'COMMISSIONING'])
  sensorMode?: 'REQUIRED' | 'COMMISSIONING';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30)
  precheckTicks?: number;

  /**
   * true — Waveshare / relés optoacoplados (LOW = ON).
   * false — SSR típico (HIGH = ON).
   */
  @IsOptional()
  @IsBoolean()
  relaysActiveLow?: boolean;

  // ── Seguridad operacional ──────────────────────────────────────────────────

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

  // ── Límites de sensores ────────────────────────────────────────────────────

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(14)
  @IsLessThan('sensorPhMax', { message: 'sensorPhMin must be less than sensorPhMax' })
  sensorPhMin?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(14)
  sensorPhMax?: number;
}
