import { IsDateString, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class AuditQueryDto {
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

  @IsOptional() @IsString()
  action?: string;

  @IsOptional() @IsString()
  entity?: string;

  @IsOptional() @IsString()
  entityId?: string;

  @IsOptional() @IsString()
  actorId?: string;

  @IsOptional() @IsString()
  actorEmail?: string;

  @IsOptional() @IsDateString()
  from?: string;

  @IsOptional() @IsDateString()
  to?: string;
}
