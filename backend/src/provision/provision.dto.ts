import { Transform } from 'class-transformer';
import { IsString, Length, Matches } from 'class-validator';
import {
  CLAIM_TOKEN_LEGACY_REGEX,
  CLAIM_TOKEN_V0_REGEX,
  CLAIM_TOKEN_V1_REGEX,
} from './claim-token.utils';

export enum ProvisionErrorCode {
  TOKEN_INVALID = 'TOKEN_INVALID',
  TOKEN_EXPIRED = 'TOKEN_EXPIRED',
  DEVICE_NOT_AUTHORIZED = 'DEVICE_NOT_AUTHORIZED',
  BACKEND_UNAVAILABLE = 'BACKEND_UNAVAILABLE',
}

export class ProvisionDeviceDto {
  /**
   * Claim token de provisioning.
   * Legacy: 8 chars. v0: RAW8.HEX16. v1: v1.RAW8.Base64URL22
   * Solo trim — nunca toUpperCase del wire (firma v1 case-sensitive).
   */
  @IsString()
  @Length(8, 40, { message: 'claimToken inválido' })
  @Matches(
    new RegExp(
      `^(?:${CLAIM_TOKEN_LEGACY_REGEX.source}|${CLAIM_TOKEN_V0_REGEX.source}|${CLAIM_TOKEN_V1_REGEX.source})$`,
    ),
    { message: 'claimToken inválido' },
  )
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  claimToken!: string;

  /**
   * MAC address del ESP32 que solicita el provisioning.
   * Formato: "AA:BB:CC:DD:EE:FF"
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
