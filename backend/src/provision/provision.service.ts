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
  normalizeMacAddress,
  parseClaimToken,
  verifyClaimSignatureV0,
  verifyClaimV1,
  type ParsedClaimToken,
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
 * Auto-provisioning ESP32 — F3A: claim v1, consume atómico antes de rotate.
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

  /**
   * Strict: firma/expiry/MAC/authz → siempre 401 TOKEN_INVALID.
   * Compatible: códigos diferenciados.
   */
  private rejectToken(
    strict: boolean,
    code: ProvisionErrorCode,
    message: string,
    logMessage: string,
  ): never {
    this.logger.warn(logMessage);
    if (strict) {
      throw this.unauthorized(ProvisionErrorCode.TOKEN_INVALID, 'Claim token inválido');
    }
    if (code === ProvisionErrorCode.DEVICE_NOT_AUTHORIZED) {
      throw this.forbidden(code, message);
    }
    throw this.unauthorized(code, message);
  }

  private assertModeAllowsKind(
    parsed: ParsedClaimToken,
    strict: boolean,
    claimSecret: string | undefined,
    ipAddress?: string,
  ): void {
    if (strict) {
      if (parsed.kind !== 'v1') {
        this.rejectToken(
          strict,
          ProvisionErrorCode.TOKEN_INVALID,
          'Claim token inválido',
          `Provisioning rechazado — strict requiere claim v1 desde ${ipAddress ?? 'IP desconocida'}`,
        );
      }
      return;
    }
    if (!claimSecret && parsed.kind !== 'legacy') {
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_INVALID,
        'Claim token inválido',
        `Provisioning rechazado — sin CLAIM_SECRET solo se acepta legacy desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }
  }

  private verifyParsedSignature(
    parsed: ParsedClaimToken,
    candidate: {
      deviceId: string;
      provisioningBoundMac: string | null;
      provisioningCodeExpiresAt: Date;
    },
    macNormalized: string,
    strict: boolean,
    claimSecret: string | undefined,
    ipAddress?: string,
  ): void {
    if (parsed.kind === 'legacy') {
      if (claimSecret && !strict) {
        this.logger.warn(
          `Legacy unsigned claim token used for "${candidate.deviceId}" — migrate operators to v1`,
        );
      }
      return;
    }

    if (!claimSecret) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_INVALID,
        'Claim token inválido',
        `Provisioning rechazado — firma presente sin CLAIM_SECRET desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }

    if (parsed.kind === 'v0') {
      if (strict) {
        this.rejectToken(
          strict,
          ProvisionErrorCode.TOKEN_INVALID,
          'Claim token inválido',
          `Provisioning rechazado — v0 no permitido en strict para "${candidate.deviceId}"`,
        );
      }
      this.logger.warn(
        `v0 claim token used for "${candidate.deviceId}" — migrate operators to v1`,
      );
      const macForHmac = candidate.provisioningBoundMac ?? '';
      if (
        !verifyClaimSignatureV0(
          parsed.rawToken,
          parsed.signature!,
          claimSecret!,
          macForHmac,
        )
      ) {
        this.rejectToken(
          strict,
          ProvisionErrorCode.TOKEN_INVALID,
          'Claim token inválido',
          `Provisioning rechazado — firma v0 inválida para "${candidate.deviceId}" desde ${ipAddress ?? 'IP desconocida'}`,
        );
      }
      return;
    }

    // v1
    if (strict) {
      if (!candidate.provisioningBoundMac) {
        this.rejectToken(
          strict,
          ProvisionErrorCode.TOKEN_INVALID,
          'Claim token inválido',
          `Provisioning rechazado — boundMac ausente en strict para "${candidate.deviceId}"`,
        );
      }
      if (candidate.provisioningBoundMac !== macNormalized) {
        this.rejectToken(
          strict,
          ProvisionErrorCode.TOKEN_INVALID,
          'Claim token inválido',
          `Provisioning rechazado — MAC mismatch strict para "${candidate.deviceId}"`,
        );
      }
    }

    const boundForCanon = candidate.provisioningBoundMac ?? '';
    if (strict && (!boundForCanon || boundForCanon !== macNormalized)) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_INVALID,
        'Claim token inválido',
        `Provisioning rechazado — boundMac inválido strict "${candidate.deviceId}"`,
      );
    }

    const expiresAtUnix = Math.floor(
      candidate.provisioningCodeExpiresAt.getTime() / 1000,
    );
    if (
      !verifyClaimV1(
        parsed.rawToken,
        parsed.signature!,
        claimSecret!,
        candidate.deviceId,
        boundForCanon,
        expiresAtUnix,
      )
    ) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_INVALID,
        'Claim token inválido',
        `Provisioning rechazado — firma v1 inválida para "${candidate.deviceId}" desde ${ipAddress ?? 'IP desconocida'}`,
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

    this.assertModeAllowsKind(parsed, strict, claimSecret, ipAddress);

    const codeHash = hashClaimToken(parsed.rawToken);
    const now = new Date();
    const macNormalized = normalizeMacAddress(dto.macAddress);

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

    if (strict) {
      if (
        !candidate.provisioningBoundMac ||
        candidate.provisioningBoundMac !== macNormalized
      ) {
        this.rejectToken(
          strict,
          ProvisionErrorCode.DEVICE_NOT_AUTHORIZED,
          'Dispositivo no autorizado para este claim token',
          `Provisioning rechazado — MAC required/mismatch strict "${candidate.deviceId}"`,
        );
      }
    } else if (
      candidate.provisioningBoundMac &&
      candidate.provisioningBoundMac !== macNormalized
    ) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.DEVICE_NOT_AUTHORIZED,
        'Dispositivo no autorizado para este claim token',
        `Provisioning rechazado — MAC no autorizada para "${candidate.deviceId}" desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }

    this.verifyParsedSignature(
      parsed,
      {
        deviceId: candidate.deviceId,
        provisioningBoundMac: candidate.provisioningBoundMac,
        provisioningCodeExpiresAt: candidate.provisioningCodeExpiresAt,
      },
      macNormalized,
      strict,
      claimSecret,
      ipAddress,
    );

    const consumeWhere = strict
      ? {
          id: candidate.id,
          provisioningCodeHash: codeHash,
          provisioningCodeExpiresAt: { gt: now },
          isAllowed: true,
          provisioningBoundMac: macNormalized,
        }
      : {
          id: candidate.id,
          provisioningCodeHash: codeHash,
          provisioningCodeExpiresAt: { gt: now },
          isAllowed: true,
          OR: [
            { provisioningBoundMac: null },
            { provisioningBoundMac: macNormalized },
          ],
        };

    const consumed = await this.prisma.device.updateMany({
      where: consumeWhere,
      data: {
        provisioningCodeHash: null,
        provisioningCodeExpiresAt: null,
        provisioningBoundMac: null,
        macAddress: macNormalized,
      },
    });

    if (consumed.count === 0) {
      this.rejectToken(
        strict,
        ProvisionErrorCode.TOKEN_INVALID,
        'Claim token inválido',
        `Provisioning rechazado — claim no consumible (carrera/usado) para "${candidate.deviceId}" desde ${ipAddress ?? 'IP desconocida'}`,
      );
    }

    let secret: string;
    try {
      ({ secret } = await this.devices.rotateCredentials(candidate.deviceId));
    } catch (err) {
      this.logger.error(
        `Provisioning falló al generar credenciales para "${candidate.deviceId}" tras consumir claim: ${err instanceof Error ? err.message : 'error desconocido'}`,
      );
      throw this.unavailable('Backend no pudo completar el provisioning');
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
