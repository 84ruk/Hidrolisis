import { IsEnum, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { LotStatus, ReactorState } from '@prisma/client';

export class CreateRecipeDto {
  @IsString() name!: string;
  @IsNumber() targetTempC!: number;
  @IsNumber() pHMin!: number;
  @IsNumber() pHMax!: number;
  @IsNumber() @Min(1) reactionDurationMin!: number;
  @IsNumber() inactivationTempC!: number;
  @IsNumber() @Min(1) inactivationDurationMin!: number;
}

export class CreateLotDto {
  @IsString() recipeId!: string;
  @IsOptional() @IsString() notes?: string;
}

export class TelemetryQueryDto {
  @IsOptional() @IsString() lotId?: string;
  @IsOptional() @IsString() deviceId?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) limit?: number;
}

export class SendCommandDto {
  @IsString() deviceId!: string;
  @IsEnum(['start', 'stop', 'emergency_stop', 'manual_mode']) command!: string;
  @IsOptional() payload?: Record<string, unknown>;
}

export class UpdateLotStatusDto {
  @IsEnum(LotStatus) status!: LotStatus;
}

export class UpdateRecipeDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsNumber() targetTempC?: number;
  @IsOptional() @IsNumber() pHMin?: number;
  @IsOptional() @IsNumber() pHMax?: number;
  @IsOptional() @IsNumber() @Min(1) reactionDurationMin?: number;
  @IsOptional() @IsNumber() inactivationTempC?: number;
  @IsOptional() @IsNumber() @Min(1) inactivationDurationMin?: number;
}
