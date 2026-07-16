import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';
import type { Request } from 'express';

/**
 * Protege los endpoints /mqtt/auth y /mqtt/acl que el broker (EMQX / mosquitto-go-auth)
 * llama para validar credenciales de dispositivos.
 *
 * El broker debe enviar: Authorization: Bearer <MQTT_HTTP_AUTH_SECRET>
 *
 * Si MQTT_HTTP_AUTH_SECRET no está configurado, los endpoints devuelven 404
 * (modo local con Mosquitto + password_file — no se necesita HTTP auth).
 */
@Injectable()
export class MqttHttpAuthGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const secret = this.config.get<string>('mqtt.httpAuthSecret');

    // Sin secret configurado → endpoint deshabilitado (dev con Mosquitto local)
    if (!secret) {
      throw new NotFoundException();
    }

    const req = context.switchToHttp().getRequest<Request>();
    const authHeader = req.headers['authorization'];

    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      throw new ForbiddenException('Missing authorization header');
    }

    const provided = authHeader.slice(7);

    // timingSafeEqual previene timing attacks al comparar secretos
    const secretBuf = Buffer.from(secret);
    const providedBuf = Buffer.from(provided);

    if (
      secretBuf.length !== providedBuf.length ||
      !timingSafeEqual(secretBuf, providedBuf)
    ) {
      throw new ForbiddenException('Invalid authorization');
    }

    return true;
  }
}
