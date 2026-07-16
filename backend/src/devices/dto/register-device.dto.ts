import { IsOptional, IsString, Length, Matches } from 'class-validator';

export class RegisterDeviceDto {
  /**
   * Identificador único del dispositivo.
   * Debe coincidir con el MQTT client ID que el ESP32 usará para conectarse.
   * Solo minúsculas, números y guiones. Ej: "reactor-001".
   */
  @IsString()
  @Length(3, 64)
  @Matches(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/, {
    message:
      'El ID solo puede contener minúsculas, números y guiones, y no puede empezar ni terminar con guión',
  })
  deviceId!: string;

  /** Nombre descriptivo opcional. Ej: "Reactor planta norte". */
  @IsString()
  @IsOptional()
  @Length(1, 128)
  label?: string;
}
