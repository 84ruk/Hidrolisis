import { Transform } from 'class-transformer';
import { IsString, Length, Matches } from 'class-validator';
import { CLAIM_TOKEN_SIGNED_REGEX, CLAIM_TOKEN_LEGACY_REGEX } from './claim-token.utils';

export enum ProvisionErrorCode {
  TOKEN_INVALID = 'TOKEN_INVALID',
  TOKEN_EXPIRED = 'TOKEN_EXPIRED',
  DEVICE_NOT_AUTHORIZED = 'DEVICE_NOT_AUTHORIZED',
  BACKEND_UNAVAILABLE = 'BACKEND_UNAVAILABLE',
}

export class ProvisionDeviceDto {
  /**
   * Claim token de provisioning.
   * Legacy: 8 caracteres alfanuméricos.
   * Firmado (F3): `XXXXXXXX.HHHHHHHHHHHHHHHH` cuando CLAIM_SECRET está activo.
   */
  @IsString()
  @Length(8, 25, { message: 'claimToken inválido' })
  @Matches(
    new RegExp(
      `^(?:${CLAIM_TOKEN_LEGACY_REGEX.source}|${CLAIM_TOKEN_SIGNED_REGEX.source})$`,
    ),
    { message: 'claimToken inválido' },
  )
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toUpperCase().trim() : value,
  )
  claimToken!: string;

  /**
   * MAC address del ESP32 que solicita el provisioning.
   * Requerido para el contrato congelado de onboarding pre-hardware.
   * Formato: "AA:BB:CC:DD:EE:FF" (hexadecimal, mayúsculas).
   * El ESP32 obtiene este valor de WiFi.macAddress().
   */
  @IsString()
  @Matches(/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/, {
    message: 'macAddress debe tener el formato AA:BB:CC:DD:EE:FF',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toUpperCase().trim() : value,
  )
  macAddress!: string;
}
