import {
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { DevicesService } from '../devices/devices.service';
import { AuditService } from '../audit/audit.service';
import { ProvisionDeviceDto, ProvisionErrorCode } from './provision.dto';
import {
  hashClaimToken,
  isClaimSecretConfigured,
  parseClaimToken,
  verifyClaimSignature,
} from './claim-token.utils';

export interface ProvisionResult {
  deviceId: string;
  mqttHost: string;
  mqttPort: number;
  mqttUsername: string;
  mqttPassword: string;
}

type ProvisionErrorBody = {
  code: ProvisionErrorCode;
  message: string;
};

/**
 * Servicio de auto-provisioning para dispositivos ESP32.
 *
 * F3: HMAC opcional (CLAIM_SECRET), rotación MQTT antes de consumir token,
 * errores genéricos en modo strict.
 */
@Injectable()
export class ProvisionService {
  private readonly logger = new Logger(ProvisionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly devices: DevicesService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  private unauthorized(code: ProvisionErrorCode, message: string): UnauthorizedException {
    return new UnauthorizedException({ code, message } satisfies ProvisionErrorBody);
  }

  private forbidden(code: ProvisionErrorCode, message: string): ForbiddenException {
    return new ForbiddenException({ code, message } satisfies ProvisionErrorBody);
  }

  private unavailable(message: string): ServiceUnavailableException {
    return new ServiceUnavailableException({
      code: ProvisionErrorCode.BACKEND_UNAVAILABLE,
      message,
    } satisfies ProvisionErrorBody);
  }

  private isClaimStrict(): boolean {
    return Boolean(this.config.get<boolean>('provisioning.claimStrict'));
  }

  private getClaimSecret(): string | undefined {
    const secret = this.config.get<string>('provisioning.claimSecret');
    return isClaimSecretConfigured(secret) ? secret : undefined;
  }

  /** En strict, no revelar si el token expiró, es inválido o la firma falló. */
  private rejectToken(
    strict: boolean,
    code: ProvisionErrorCode,
    message: string,
    logMessage: string,
  ): never {
    this.logger.warn(logMessage);
    if (
      strict &&
      code !== ProvisionErrorCode.DEVICE_NOT_AUTHORIZED
    ) {
      throw this.unauthorized(ProvisionErrorCode.TOKEN_INVALID, 'Claim token inválido');
    }
    if (code === ProvisionErrorCode.DEVICE_NOT_AUTHORIZED) {
      throw this.forbidden(code, message);
    }
    throw this.unauthorized(code, message);
  }

  private validateClaimSignature(
    parsed: { rawToken: string; signature: string | null },
    macNormalized: string,
    deviceId: string,
    strict: boolean,
    claimSecret: string | undefined,
    ipAddress?: string,
  ): void {
    const secretEnabled = Boolean(claimSecret);

    if (strict) {
      if (!secretEnabled || !parsed.signature) {
        this.rejectToken(
          strict,
          ProvisionErrorCode.TOKEN_INVALID,
          'Claim token inválido',
          `Provisioning rechazado — firma HMAC requerida para "${deviceId}" desde ${ipAddress ?? 'IP desconocida'}`,
        );
      }
    }

    if (!parsed.signature) {
      if (secretEnabled && !strict) {
        this.logger.warn(
          `Legacy unsigned claim token used for "${deviceId}" — enable CLAIM_STRICT after migrating operators to signed tokens`,
        );
      }
      return;
    }

    if (!secretEnabled) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_INVALID,
        'Claim token inválido',
        `Provisioning rechazado — firma presente sin CLAIM_SECRET desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }

    if (
      !verifyClaimSignature(
        parsed.rawToken,
        parsed.signature,
        claimSecret!,
        macNormalized,
      )
    ) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_INVALID,
        'Claim token inválido',
        `Provisioning rechazado — firma HMAC inválida para "${deviceId}" desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }
  }

  async provision(
    dto: ProvisionDeviceDto,
    ipAddress?: string,
  ): Promise<ProvisionResult> {
    const strict = this.isClaimStrict();
    const claimSecret = this.getClaimSecret();
    const parsed = parseClaimToken(dto.claimToken);

    if (!parsed) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_INVALID,
        'Claim token inválido',
        `Intento de provisioning fallido — formato de claim token inválido desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }

    const codeHash = hashClaimToken(parsed.rawToken);
    const now = new Date();
    const macNormalized = dto.macAddress.toUpperCase();

    const candidate = await this.prisma.device.findFirst({
      where: {
        provisioningCodeHash: codeHash,
      },
      select: {
        id: true,
        deviceId: true,
        isAllowed: true,
        macAddress: true,
        provisioningCodeExpiresAt: true,
        provisioningBoundMac: true,
      },
    });

    if (!candidate) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_INVALID,
        'Claim token inválido',
        `Intento de provisioning fallido — claim token inválido desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }

    if (!candidate.provisioningCodeExpiresAt || candidate.provisioningCodeExpiresAt <= now) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_EXPIRED,
        'Claim token expirado',
        `Provisioning rechazado — claim token expirado para "${candidate.deviceId}" desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }

    if (!candidate.isAllowed) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.DEVICE_NOT_AUTHORIZED,
        'Dispositivo no autorizado para provisioning',
        `Provisioning rechazado — dispositivo no autorizado "${candidate.deviceId}" desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }

    if (candidate.provisioningBoundMac && candidate.provisioningBoundMac !== macNormalized) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.DEVICE_NOT_AUTHORIZED,
        'Dispositivo no autorizado para este claim token',
        `Provisioning rechazado — MAC no autorizada para "${candidate.deviceId}" desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }

    this.validateClaimSignature(
      parsed,
      candidate.provisioningBoundMac ?? '',
      candidate.deviceId,
      strict,
      claimSecret,
      ipAddress,
    );

    let secret: string;
    try {
      ({ secret } = await this.devices.rotateCredentials(candidate.deviceId));
    } catch (err) {
      this.logger.error(
        `Provisioning falló al generar credenciales para "${candidate.deviceId}": ${err instanceof Error ? err.message : 'error desconocido'}`,
      );
      throw this.unavailable('Backend no pudo completar el provisioning');
    }

    const consumed = await this.prisma.device.updateMany({
      where: {
        id: candidate.id,
        provisioningCodeHash: codeHash,
        provisioningCodeExpiresAt: { gt: now },
        isAllowed: true,
        OR: [
          { provisioningBoundMac: null },
          { provisioningBoundMac: macNormalized },
        ],
      },
      data: {
        provisioningCodeHash: null,
        provisioningCodeExpiresAt: null,
        provisioningBoundMac: null,
        macAddress: macNormalized,
      },
    });

    if (consumed.count === 0) {
      this.logger.warn(
        `Credenciales rotadas para "${candidate.deviceId}" pero el claim token ya no pudo consumirse — posible concurrencia`,
      );
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_INVALID,
        'Claim token inválido',
        `Provisioning rechazado — claim token consumido concurrentemente para "${candidate.deviceId}" desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }

    const mqttHost = this.config.get<string>('mqtt.deviceHost') ?? 'localhost';
    const mqttPort = this.config.get<number>('mqtt.devicePort') ?? 1883;

    await this.audit.log({
      action: 'device.provisioned',
      entity: 'Device',
      entityId: candidate.deviceId,
      ipAddress,
      metadata: { mqttHost, mqttPort },
    });

    this.logger.log(`Dispositivo "${candidate.deviceId}" provisionado exitosamente`);

    return {
      deviceId: candidate.deviceId,
      mqttHost,
      mqttPort,
      mqttUsername: candidate.deviceId,
      mqttPassword: secret,
    };
  }
}
