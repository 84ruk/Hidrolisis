import { Logger } from '@nestjs/common';
import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';

const wsOrigins = (process.env.WEBSOCKET_CORS_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { UsersService } from '../users/users.service';
import { UserStatus } from '@prisma/client';
import { TokenPayload } from '../auth/interfaces/token-payload.interface';
import { ACCESS_TOKEN_COOKIE } from '../auth/auth.cookies';
import type { DeviceWithComputedStatus } from '../devices/devices.service';
import {
  DEVICE_UPDATE_EVENT,
  DeviceUpdateReason,
  buildDeviceUpdateEvent,
  resolveClientWsRooms,
  resolveDeviceUpdateEmitRooms,
} from '../devices/device-update.types';
import { DeviceUpdateVersionStore } from '../devices/device-update-version.store';
import { resolveTenantWsEmitRooms } from '../common/utils/ws-tenant.utils';
import {
  ALARM_EVENT,
  TELEMETRY_EVENT,
} from '../common/utils/telemetry-alarm-ws.types';

@WebSocketGateway({
  cors: { origin: wsOrigins, credentials: true },
})
export class ReactorGateway {
  private readonly logger = new Logger(ReactorGateway.name);

  private readonly deviceUpdateVersions = new DeviceUpdateVersionStore();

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

      const rooms = resolveClientWsRooms(user);
      if (!rooms) {
        throw new Error('User is not assigned to any tenant');
      }

      for (const room of rooms) {
        await client.join(room);
      }

      client.data.user = user;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unauthorized';
      this.logger.warn(`WS unauthorized connection: ${message}`);
      client.disconnect(true);
    }
  }

  emitTelemetry(reading: unknown, tenantId: string | null): void {
    this.emitToTenantRooms(tenantId, TELEMETRY_EVENT, reading);
  }

  emitAlarm(alarm: unknown, tenantId: string | null): void {
    this.emitToTenantRooms(tenantId, ALARM_EVENT, alarm);
  }

  private emitToTenantRooms(
    tenantId: string | null,
    event: string,
    payload: unknown,
  ): void {
    for (const room of resolveTenantWsEmitRooms(tenantId)) {
      this.server.to(room).emit(event, payload);
    }
  }

  /**
   * Emite envelope `device:update` a rooms por tenant (F2 + F3).
   */
  emitDeviceUpdate(device: DeviceWithComputedStatus, reason: DeviceUpdateReason): void {
    const version = this.deviceUpdateVersions.next(device.deviceId);
    const envelope = buildDeviceUpdateEvent(device, reason, version);
    const rooms = resolveDeviceUpdateEmitRooms(device.tenantId);

    for (const room of rooms) {
      this.server.to(room).emit(DEVICE_UPDATE_EVENT, envelope);
    }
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
