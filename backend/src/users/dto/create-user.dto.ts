import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsEnum, IsOptional, IsString, IsStrongPassword, MaxLength } from 'class-validator';
import { Role, UserStatus } from '@prisma/client';

/**
 * Creación de usuario: uso administrativo (POST /users) y registro (AuthService.register).
 * Incluye password porque el service hashea aquí; Auth no duplica, solo llama a UsersService.create().
 */
export class CreateUserDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ description: 'Min 8 chars, 1 uppercase, 1 number, 1 symbol' })
  @IsStrongPassword(
    { minLength: 8, minUppercase: 1, minNumbers: 1, minSymbols: 1, minLowercase: 0 },
    { message: 'password must be at least 8 characters and include 1 uppercase letter, 1 number, and 1 symbol' },
  )
  password!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  @ApiPropertyOptional({ enum: Role })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @ApiPropertyOptional({ enum: UserStatus })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;
}
