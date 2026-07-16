import { IsEnum, IsNumber, IsOptional, IsString, Max, Min, IsInt } from 'class-validator';
import { Type } from 'class-transformer';
import { LotStatus, ReactorState } from '@prisma/client';
import { IsLessThan } from '../../common/validators/is-less-than.validator';

export class CreateRecipeDto {
  @IsString() name!: string;

  @IsNumber() @Min(0) @IsLessThan('inactivationTempC')
  targetTempC!: number;

  @IsNumber() @Min(0) @Max(14) @IsLessThan('pHMax')
  pHMin!: number;

  @IsNumber() @Min(0) @Max(14)
  pHMax!: number;

  @IsNumber() @Min(1) reactionDurationMin!: number;

  @IsNumber() @Min(0)
  inactivationTempC!: number;

  @IsNumber() @Min(1) inactivationDurationMin!: number;
}

export class CreateLotDto {
  @IsString() recipeId!: string;
  @IsOptional() @IsString() notes?: string;
}

export class TelemetryQueryDto {
  @IsOptional() @IsString() lotId?: string;
  @IsOptional() @IsString() deviceId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) limit?: number;
}

export class SendCommandDto {
  @IsString() deviceId!: string;
  @IsEnum(['start', 'stop', 'emergency_stop', 'manual_mode', 'test_relay']) command!: string;
  @IsOptional() payload?: Record<string, unknown>;
}

export class UpdateLotStatusDto {
  @IsEnum(LotStatus) status!: LotStatus;
}

export class LotQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number;

  @IsOptional() @IsEnum(LotStatus)
  status?: LotStatus;

  @IsOptional() @IsString()
  recipeId?: string;
}

export class UpdateRecipeDto {
  @IsOptional() @IsString() name?: string;

  @IsOptional() @IsNumber() @Min(0) @IsLessThan('inactivationTempC')
  targetTempC?: number;

  @IsOptional() @IsNumber() @Min(0) @Max(14) @IsLessThan('pHMax')
  pHMin?: number;

  @IsOptional() @IsNumber() @Min(0) @Max(14)
  pHMax?: number;

  @IsOptional() @IsNumber() @Min(1) reactionDurationMin?: number;

  @IsOptional() @IsNumber() @Min(0)
  inactivationTempC?: number;

  @IsOptional() @IsNumber() @Min(1) inactivationDurationMin?: number;
}
