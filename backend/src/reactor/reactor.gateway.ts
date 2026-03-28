import { Logger } from '@nestjs/common';
import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { UsersService } from '../users/users.service';
import { UserStatus } from '@prisma/client';
import { TokenPayload } from '../auth/interfaces/token-payload.interface';
import { ACCESS_TOKEN_COOKIE } from '../auth/auth.cookies';

@WebSocketGateway({
  cors: {
    origin: ['http://localhost:3000', 'http://127.0.0.1:3000'],
    credentials: true,
  },
})
export class ReactorGateway {
  private readonly logger = new Logger(ReactorGateway.name);

  @WebSocketServer()
  private server!: Server;

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly users: UsersService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    try {
      const token = this.extractAccessToken(client);
      if (!token) throw new Error('Missing access token');

      const payload = this.jwt.verify<TokenPayload>(token, {
        secret: this.config.get<string>('JWT_SECRET'),
      });

      if (payload.type !== 'access') {
        throw new Error('Invalid token type');
      }

      const user = await this.users.findOne(payload.sub);
      if (user.status !== UserStatus.ACTIVE) {
        throw new Error('Account is not active');
      }

      client.data.user = user;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unauthorized';
      this.logger.warn(`WS unauthorized connection: ${message}`);
      client.disconnect(true);
    }
  }

  emitTelemetry(reading: unknown): void {
    this.server.emit('telemetry', reading);
  }

  emitAlarm(alarm: unknown): void {
    this.server.emit('alarm', alarm);
  }

  emitDeviceUpdate(device: unknown): void {
    this.server.emit('device:update', device);
  }

  private extractAccessToken(client: Socket): string | null {
    const authHeader = client.handshake.headers['authorization'];
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader.slice('Bearer '.length).trim();
    }

    const cookies = client.handshake.headers.cookie;
    if (!cookies) return null;

    const parsed = this.parseCookies(cookies);
    const token = parsed[ACCESS_TOKEN_COOKIE];
    return typeof token === 'string' ? token : null;
  }

  private parseCookies(header: string): Record<string, string> {
    const result: Record<string, string> = {};
    const pairs = header.split(';');
    for (const pair of pairs) {
      const index = pair.indexOf('=');
      if (index < 0) continue;
      const key = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (!key) continue;
      result[key] = decodeURIComponent(value);
    }
    return result;
  }
}
