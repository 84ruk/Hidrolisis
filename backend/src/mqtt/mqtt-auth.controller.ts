import { Body, Controller, HttpCode, HttpStatus, Logger, Post, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import { PrismaService } from '../prisma/prisma.service';
import { MqttHttpAuthGuard } from './guards/mqtt-http-auth.guard';
import { MqttAclCallbackDto, MqttAuthCallbackDto } from './dto/mqtt-auth.dto';
import { CredentialLifecycleService } from '../credential-lifecycle/credential-lifecycle.service';

/** Resultado estándar esperado por EMQX y mosquitto-go-auth */
type AuthResult = { result: 'allow' | 'deny' };

/**
 * Endpoints de autenticación y autorización MQTT para EMQX (o mosquitto-go-auth).
 *
 * Están protegidos por MqttHttpAuthGuard: el broker debe enviar
 * Authorization: Bearer <MQTT_HTTP_AUTH_SECRET>.
 *
 * Si MQTT_HTTP_AUTH_SECRET no está configurado, los endpoints devuelven 404
 * (modo desarrollo con Mosquitto local + password_file).
 *
 * Auth de device (F4):
 *   - current deviceSecret siempre si device autorizado;
 *   - pendingSecretHash solo en pending_broker_cutover | pending_proof | pending_finalize;
 *   - pendingAuthAt = reloj Nest al verificar pending (no clocks del device).
 */
@Controller('mqtt')
@UseGuards(MqttHttpAuthGuard)
@SkipThrottle()
export class MqttAuthController {
  private readonly logger = new Logger(MqttAuthController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly lifecycle: CredentialLifecycleService,
  ) {}

  /**
   * Valida las credenciales de una conexión MQTT entrante.
   *
   * Flujo:
   *   1. Si el username coincide con el cliente backend → comparación directa de password.
   *   2. En cualquier otro caso → se trata como deviceId y se valida el argon2 hash en BD.
   */
  @Post('auth')
  @HttpCode(HttpStatus.OK)
  async authenticateClient(@Body() dto: MqttAuthCallbackDto): Promise<AuthResult> {
    const backendUsername = this.config.get<string>('mqtt.username');
    const backendPassword = this.config.get<string>('mqtt.password');

    if (dto.username === backendUsername) {
      if (!backendPassword || dto.password !== backendPassword) {
        this.logger.warn(`MQTT auth denied for backend client: invalid password`);
        return { result: 'deny' };
      }
      return { result: 'allow' };
    }

    return this.authenticateDevice(dto.username, dto.password);
  }

  /**
   * Valida que un cliente MQTT tenga permiso para publicar o suscribirse a un topic.
   *
   * Reglas:
   *   - El cliente backend (MQTT_USERNAME) tiene acceso a todos los topics.
   *   - Cualquier otro cliente (deviceId) solo puede acceder a  reactor/{deviceId}/*.
   */
  @Post('acl')
  @HttpCode(HttpStatus.OK)
  checkAcl(@Body() dto: MqttAclCallbackDto): AuthResult {
    const backendUsername = this.config.get<string>('mqtt.username');

    if (dto.username === backendUsername) {
      return { result: 'allow' };
    }

    // Los devices solo pueden acceder al namespace de su propio deviceId
    const allowed = dto.topic.startsWith(`reactor/${dto.username}/`);
    if (!allowed) {
      this.logger.warn(
        `MQTT ACL denied: device "${dto.username}" → topic "${dto.topic}" (${dto.action})`,
      );
    }
    return { result: allowed ? 'allow' : 'deny' };
  }

  private async authenticateDevice(deviceId: string, secret: string): Promise<AuthResult> {
    try {
      const device = await this.prisma.device.findUnique({
        where: { deviceId },
        select: {
          id:           true,
          isAllowed:    true,
          deviceSecret: true,
          tenantId:     true,
          tenant: { select: { status: true, slug: true } },
        },
      });

      if (!device || !device.isAllowed) {
        this.logger.warn(`MQTT auth denied: device "${deviceId}" not found or not allowed`);
        return { result: 'deny' };
      }

      // Rechaza si el tenant está suspendido o eliminado
      if (device.tenantId && device.tenant) {
        const tenantStatus = device.tenant.status;
        if (tenantStatus === 'SUSPENDED' || tenantStatus === 'DELETED') {
          this.logger.warn(
            `MQTT auth denied: device "${deviceId}" tenant "${device.tenant.slug}" is ${tenantStatus}`,
          );
          return { result: 'deny' };
        }
      }

      if (!device.deviceSecret) {
        // Sin secret actual: aún puede autenticar con pending en gracia (lifecycle)
        const viaPendingOnly = await this.lifecycle.verifyMqttDeviceSecret({
          devicePk: device.id,
          mqttDeviceId: deviceId,
          currentSecretHash: null,
          secret,
        });
        if (viaPendingOnly === 'pending') {
          return { result: 'allow' };
        }
        this.logger.warn(`MQTT auth denied: device "${deviceId}" no secret`);
        return { result: 'deny' };
      }

      const via = await this.lifecycle.verifyMqttDeviceSecret({
        devicePk: device.id,
        mqttDeviceId: deviceId,
        currentSecretHash: device.deviceSecret,
        secret,
      });

      if (via === 'deny') {
        this.logger.warn(`MQTT auth denied: device "${deviceId}" invalid secret`);
        return { result: 'deny' };
      }
      return { result: 'allow' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`MQTT auth error for device "${deviceId}": ${msg}`);
      return { result: 'deny' };
    }
  }
}
