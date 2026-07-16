import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsStrongPassword } from 'class-validator';

export class ChangePasswordDto {
  @ApiProperty({ description: 'Contraseña actual del usuario' })
  @IsNotEmpty()
  @IsString()
  currentPassword!: string;

  @ApiProperty({ description: 'Min 8 chars, 1 uppercase, 1 number, 1 symbol' })
  @IsStrongPassword(
    { minLength: 8, minUppercase: 1, minNumbers: 1, minSymbols: 1, minLowercase: 0 },
    { message: 'newPassword must be at least 8 characters and include 1 uppercase letter, 1 number, and 1 symbol' },
  )
  newPassword!: string;
}
