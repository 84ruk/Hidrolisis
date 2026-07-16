import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Role } from '@prisma/client';
import { io, Socket } from 'socket.io-client';
import { TelemetryService } from '../../src/reactor/services/telemetry.service';
import { AlarmService } from '../../src/reactor/services/alarm.service';
import { TELEMETRY_EVENT, ALARM_EVENT } from '../../src/common/utils/telemetry-alarm-ws.types';
import {
  createE2eApp,
  createUserInDb,
  createTenantInDb,
  listenE2eApp,
  loginUser,
  truncateUsers,
  truncateTenants,
} from './test-utils';

function createWsClient(port: number, accessToken?: string): Socket {
  return io(`http://127.0.0.1:${port}`, {
    transports: ['websocket'],
    autoConnect: true,
    reconnection: false,
    extraHeaders: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  });
}

function waitForConnect(socket: Socket, timeoutMs = 5000): Promise<void> {
  if (socket.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WS connect timeout')), timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function onceEvent<T>(socket: Socket, event: string, timeoutMs = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timeout waiting for ${event}`)),
      timeoutMs,
    );
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

async function expectNoEvent(socket: Socket, event: string, windowMs = 700): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const handler = () => reject(new Error(`unexpected ${event}`));
    socket.on(event, handler);
    setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, windowMs);
  });
}

async function seedDevice(
  prisma: PrismaService,
  deviceId: string,
  tenantId: string | null,
): Promise<void> {
  const now = new Date();
  await prisma.device.create({
    data: {
      deviceId,
      isAllowed: true,
      firstSeenAt: now,
      lastSeenAt: now,
      tenantId,
    },
  });
}

describe('telemetry / alarm WebSocket tenant isolation (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let port: number;
  let telemetryService: TelemetryService;
  let alarmService: AlarmService;

  let tenantAId: string;
  let tenantBId: string;
  let tokenAdminA: string;
  let tokenAdminB: string;
  let tokenSuperAdmin: string;

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    port = await listenE2eApp(app);
    prisma = app.get(PrismaService);
    telemetryService = app.get(TelemetryService);
    alarmService = app.get(AlarmService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.telemetryReading.deleteMany({});
    await prisma.reactorAlarm.deleteMany({});
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantAId = await createTenantInDb(prisma, { name: 'Tenant A', slug: 'tel-alarm-a' });
    tenantBId = await createTenantInDb(prisma, { name: 'Tenant B', slug: 'tel-alarm-b' });

    await createUserInDb(prisma, {
      email: 'tel-admin-a@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: tenantAId,
    });
    await createUserInDb(prisma, {
      email: 'tel-admin-b@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: tenantBId,
    });
    await createUserInDb(prisma, {
      email: 'tel-superadmin@test.com',
      password: 'Super123!',
      role: Role.SUPERADMIN,
    });

    tokenAdminA = (
      await loginUser(app.getHttpServer(), 'tel-admin-a@test.com', 'Admin123!')
    ).accessToken;
    tokenAdminB = (
      await loginUser(app.getHttpServer(), 'tel-admin-b@test.com', 'Admin123!')
    ).accessToken;
    tokenSuperAdmin = (
      await loginUser(app.getHttpServer(), 'tel-superadmin@test.com', 'Super123!')
    ).accessToken;

    await seedDevice(prisma, 'device-tel-a', tenantAId);
    await seedDevice(prisma, 'device-tel-b', tenantBId);
    await seedDevice(prisma, 'device-tel-unassigned', null);
  });

  describe('telemetry', () => {
    it('ADMIN tenant A recibe telemetry de device A y no de tenant B', async () => {
      const socketA = createWsClient(port, tokenAdminA);
      const socketB = createWsClient(port, tokenAdminB);
      await waitForConnect(socketA);
      await waitForConnect(socketB);

      const pendingA = onceEvent<Record<string, unknown>>(socketA, TELEMETRY_EVENT);
      await telemetryService.handleTelemetry({ deviceId: 'device-tel-a', heaterOn: true });
      const readingA = await pendingA;
      expect(readingA.deviceId).toBe('device-tel-a');

      await expectNoEvent(socketB, TELEMETRY_EVENT);

      socketA.disconnect();
      socketB.disconnect();
    });

    it('ADMIN tenant B recibe telemetry de device B y no de tenant A', async () => {
      const socketA = createWsClient(port, tokenAdminA);
      const socketB = createWsClient(port, tokenAdminB);
      await waitForConnect(socketA);
      await waitForConnect(socketB);

      const pendingB = onceEvent<Record<string, unknown>>(socketB, TELEMETRY_EVENT);
      await telemetryService.handleTelemetry({ deviceId: 'device-tel-b', heaterOn: false });
      const readingB = await pendingB;
      expect(readingB.deviceId).toBe('device-tel-b');

      await expectNoEvent(socketA, TELEMETRY_EVENT);

      socketA.disconnect();
      socketB.disconnect();
    });

    it('SUPERADMIN recibe telemetry de ambos tenants', async () => {
      const socket = createWsClient(port, tokenSuperAdmin);
      await waitForConnect(socket);

      const pendingA = onceEvent<Record<string, unknown>>(socket, TELEMETRY_EVENT);
      await telemetryService.handleTelemetry({ deviceId: 'device-tel-a', pumpActive: true });
      const readingA = await pendingA;
      expect(readingA.deviceId).toBe('device-tel-a');

      const pendingB = onceEvent<Record<string, unknown>>(socket, TELEMETRY_EVENT);
      await telemetryService.handleTelemetry({ deviceId: 'device-tel-b', pumpActive: false });
      const readingB = await pendingB;
      expect(readingB.deviceId).toBe('device-tel-b');

      socket.disconnect();
    });

    it('device sin tenant emite telemetry solo a SUPERADMIN', async () => {
      const socketA = createWsClient(port, tokenAdminA);
      const socketSuper = createWsClient(port, tokenSuperAdmin);
      await waitForConnect(socketA);
      await waitForConnect(socketSuper);

      const pending = onceEvent<Record<string, unknown>>(socketSuper, TELEMETRY_EVENT);
      await telemetryService.handleTelemetry({ deviceId: 'device-tel-unassigned' });
      const reading = await pending;
      expect(reading.deviceId).toBe('device-tel-unassigned');

      await expectNoEvent(socketA, TELEMETRY_EVENT);

      socketA.disconnect();
      socketSuper.disconnect();
    });

    it('device desconocido emite telemetry solo a SUPERADMIN', async () => {
      const socketA = createWsClient(port, tokenAdminA);
      const socketSuper = createWsClient(port, tokenSuperAdmin);
      await waitForConnect(socketA);
      await waitForConnect(socketSuper);

      const pending = onceEvent<Record<string, unknown>>(socketSuper, TELEMETRY_EVENT);
      await telemetryService.handleTelemetry({ deviceId: 'device-unknown-999' });
      const reading = await pending;
      expect(reading.deviceId).toBe('device-unknown-999');

      await expectNoEvent(socketA, TELEMETRY_EVENT);

      socketA.disconnect();
      socketSuper.disconnect();
    });
  });

  describe('alarm', () => {
    it('ADMIN tenant A recibe alarm de device A y no de tenant B', async () => {
      const socketA = createWsClient(port, tokenAdminA);
      const socketB = createWsClient(port, tokenAdminB);
      await waitForConnect(socketA);
      await waitForConnect(socketB);

      const pendingA = onceEvent<Record<string, unknown>>(socketA, ALARM_EVENT);
      await alarmService.handleAlarm({
        deviceId: 'device-tel-a',
        message: 'Alarma tenant A',
      });
      const alarmA = await pendingA;
      expect(alarmA.deviceId).toBe('device-tel-a');

      await expectNoEvent(socketB, ALARM_EVENT);

      socketA.disconnect();
      socketB.disconnect();
    });

    it('ADMIN tenant B no recibe alarm de device A', async () => {
      const socketA = createWsClient(port, tokenAdminA);
      const socketB = createWsClient(port, tokenAdminB);
      await waitForConnect(socketA);
      await waitForConnect(socketB);

      const pendingA = onceEvent<Record<string, unknown>>(socketA, ALARM_EVENT);
      await alarmService.handleAlarm({
        deviceId: 'device-tel-a',
        message: 'Solo A',
      });
      await pendingA;

      await expectNoEvent(socketB, ALARM_EVENT);

      socketA.disconnect();
      socketB.disconnect();
    });

    it('SUPERADMIN recibe alarm de todos los tenants', async () => {
      const socket = createWsClient(port, tokenSuperAdmin);
      await waitForConnect(socket);

      const pendingA = onceEvent<Record<string, unknown>>(socket, ALARM_EVENT);
      await alarmService.handleAlarm({ deviceId: 'device-tel-a', message: 'A' });
      expect((await pendingA).deviceId).toBe('device-tel-a');

      const pendingB = onceEvent<Record<string, unknown>>(socket, ALARM_EVENT);
      await alarmService.handleAlarm({ deviceId: 'device-tel-b', message: 'B' });
      expect((await pendingB).deviceId).toBe('device-tel-b');

      socket.disconnect();
    });

    it('device sin tenant emite alarm solo a SUPERADMIN', async () => {
      const socketA = createWsClient(port, tokenAdminA);
      const socketSuper = createWsClient(port, tokenSuperAdmin);
      await waitForConnect(socketA);
      await waitForConnect(socketSuper);

      const pending = onceEvent<Record<string, unknown>>(socketSuper, ALARM_EVENT);
      await alarmService.handleAlarm({
        deviceId: 'device-tel-unassigned',
        message: 'Unassigned',
      });
      expect((await pending).deviceId).toBe('device-tel-unassigned');

      await expectNoEvent(socketA, ALARM_EVENT);

      socketA.disconnect();
      socketSuper.disconnect();
    });

    it('device desconocido emite alarm solo a SUPERADMIN', async () => {
      const socketA = createWsClient(port, tokenAdminA);
      const socketSuper = createWsClient(port, tokenSuperAdmin);
      await waitForConnect(socketA);
      await waitForConnect(socketSuper);

      const pending = onceEvent<Record<string, unknown>>(socketSuper, ALARM_EVENT);
      await alarmService.handleAlarm({
        deviceId: 'device-unknown-alarm',
        message: 'Unknown',
      });
      expect((await pending).deviceId).toBe('device-unknown-alarm');

      await expectNoEvent(socketA, ALARM_EVENT);

      socketA.disconnect();
      socketSuper.disconnect();
    });
  });
});

// Auth WS: mismo ReactorGateway + resolveClientWsRooms que device:update.
// Cobertura e2e auth: backend/test/e2e/device-update-tenant.e2e-spec.ts
