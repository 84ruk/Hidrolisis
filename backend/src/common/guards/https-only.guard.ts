import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

/**
 * Rechaza peticiones HTTP planas en entorno de producción.
 *
 * En producción detrás de un proxy (nginx, Caddy, ALB), el campo
 * `x-forwarded-proto` indica el protocolo original del cliente.
 * `req.protocol` refleja solo la conexión al proceso Node, que
 * suele ser HTTP aunque el cliente use HTTPS externamente.
 *
 * En desarrollo (NODE_ENV != production) el guard es un no-op.
 */
@Injectable()
export class HttpsOnlyGuard implements CanActivate {
  private readonly isProd: boolean;

  constructor(private readonly config: ConfigService) {
    this.isProd = this.config.get<string>('NODE_ENV') === 'production';
  }

  canActivate(ctx: ExecutionContext): boolean {
    if (!this.isProd) return true;

    const req    = ctx.switchToHttp().getRequest<Request>();
    const proto  = (req.headers['x-forwarded-proto'] as string) ?? req.protocol;
    const isHttps = proto === 'https' || proto?.startsWith('https');

    if (!isHttps) {
      throw new ForbiddenException(
        'Esta operación requiere una conexión segura (HTTPS)',
      );
    }
    return true;
  }
}
