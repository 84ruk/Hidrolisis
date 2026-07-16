import { IsOptional, IsString, Matches } from 'class-validator';
import { Transform } from 'class-transformer';

/**
 * Cuerpo opcional para POST /devices/:id/provision/generate.
 *
 * Si se incluye `boundMac`, el código solo será válido para el dispositivo
 * que presente exactamente ese MAC durante el provisioning (F3-B).
 *
 * Omitir `boundMac` genera un código sin restricción de MAC — útil para
 * el primer provisioning de un dispositivo nunca visto antes.
 */
export class GenerateProvisioningCodeDto {
  /**
   * MAC address del ESP32 al que se vincula el código.
   * Formato: "AA:BB:CC:DD:EE:FF" (hexadecimal, mayúsculas, separado por dos puntos).
   * El ESP32 reporta su MAC en el heartbeat (campo `macAddress`).
   */
  @IsOptional()
  @IsString()
  @Matches(/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/, {
    message:
      'boundMac debe tener el formato AA:BB:CC:DD:EE:FF (hexadecimal en mayúsculas)',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toUpperCase().trim() : value,
  )
  boundMac?: string;
}
