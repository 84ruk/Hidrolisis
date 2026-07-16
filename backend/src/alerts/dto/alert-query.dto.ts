import { IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { OperationalAlertSeverity, OperationalAlertType } from '@prisma/client';

export class AlertQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @IsEnum(OperationalAlertType)
  type?: OperationalAlertType;

  @IsOptional()
  @IsEnum(OperationalAlertSeverity)
  severity?: OperationalAlertSeverity;

  @IsOptional() @IsString()
  entity?: string;

  @IsOptional() @IsString()
  entityId?: string;

  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  resolved?: boolean;

  @IsOptional() @IsDateString()
  from?: string;

  @IsOptional() @IsDateString()
  to?: string;
}
