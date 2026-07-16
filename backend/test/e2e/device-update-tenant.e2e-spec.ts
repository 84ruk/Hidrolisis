import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Role } from '@prisma/client';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { ReactorGateway } from '../../src/reactor/reactor.gateway';
import { DevicesService } from '../../src/devices/devices.service';
import {
  DEVICE_UPDATE_EVENT,
  DEVICE_UPDATE_REASONS,
  type DeviceUpdateReason,
} from '../../src/devices/device-update.types';
import {
  createE2eApp,
  createUserInDb,
  createTenantInDb,
  listenE2eApp,
  loginUser,
  truncateUsers,
  truncateTenants,
} from './test-utils';

// ── WebSocket helpers ───────────────────────────────────────────────────────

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

function waitForDisconnect(socket: Socket, timeoutMs = 5000): Promise<void> {
  if (!socket.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WS disconnect timeout')), timeoutMs);
    socket.once('disconnect', () => {
      clearTimeout(timer);
      resolve();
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

function assertDeviceUpdateEnvelope(
  envelope: unknown,
): asserts envelope is {
  version: number;
  updatedAt: string;
  reason: DeviceUpdateReason;
  device: Record<string, unknown>;
} {
  expect(envelope).toEqual(
    expect.objectContaining({
      version: expect.any(Number),
      updatedAt: expect.any(String),
      reason: expect.any(String),
      device: expect.any(Object),
    }),
  );
  const e = envelope as { reason: string; device: Record<string, unknown> };
  expect(DEVICE_UPDATE_REASONS).toContain(e.reason);
  expect(e.device).toHaveProperty('deviceId');
  expect(e.device).toHaveProperty('status');
  expect(e.device).toHaveProperty('updatedAt');
  expect(e.device).not.toHaveProperty('deviceSecret');
}

async function seedDevice(
  prisma: PrismaService,
  deviceId: string,
  opts: { tenantId?: string | null; isAllowed?: boolean } = {},
): Promise<void> {
  const now = new Date();
  await prisma.device.create({
    data: {
      deviceId,
      isAllowed: opts.isAllowed ?? true,
      firstSeenAt: now,
      lastSeenAt: now,
      tenantId: opts.tenantId ?? null,
    },
  });
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('device:update WebSocket tenant isolation (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let port: number;
  let gateway: ReactorGateway;
  let devicesService: DevicesService;

  let tenantAId: string;
  let tenantBId: string;
  let tokenAdminA: string;
  let tokenAdminB: string;
  let tokenSuperAdmin: string;
  let tokenOrphanAdmin: string;

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    port = await listenE2eApp(app);
    prisma = app.get(PrismaService);
    gateway = app.get(ReactorGateway);
    devicesService = app.get(DevicesService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantAId = await createTenantInDb(prisma, { name: 'Tenant A', slug: 'tenant-a-ws' });
    tenantBId = await createTenantInDb(prisma, { name: 'Tenant B', slug: 'tenant-b-ws' });

    await createUserInDb(prisma, {
      email: 'ws-admin-a@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: tenantAId,
    });
    await createUserInDb(prisma, {
      email: 'ws-admin-b@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: tenantBId,
    });
    await createUserInDb(prisma, {
      email: 'ws-superadmin@test.com',
      password: 'Super123!',
      role: Role.SUPERADMIN,
    });
    await createUserInDb(prisma, {
      email: 'ws-orphan@test.com',
      password: 'Orphan123!',
      role: Role.ADMIN,
    });

    tokenAdminA = (
      await loginUser(app.getHttpServer(), 'ws-admin-a@test.com', 'Admin123!')
    ).accessToken;
    tokenAdminB = (
      await loginUser(app.getHttpServer(), 'ws-admin-b@test.com', 'Admin123!')
    ).accessToken;
    tokenSuperAdmin = (
      await loginUser(app.getHttpServer(), 'ws-superadmin@test.com', 'Super123!')
    ).accessToken;
    tokenOrphanAdmin = (
      await loginUser(app.getHttpServer(), 'ws-orphan@test.com', 'Orphan123!')
    ).accessToken;

    await seedDevice(prisma, 'device-ws-a', { tenantId: tenantAId });
    await seedDevice(prisma, 'device-ws-b', { tenantId: tenantBId });
    await seedDevice(prisma, 'device-ws-unassigned', { tenantId: null });
  });

  async function emitUpdate(deviceId: string, reason: DeviceUpdateReason = 'heartbeat'): Promise<void> {
    const snapshot = await devicesService.findOne(deviceId);
    gateway.emitDeviceUpdate(snapshot, reason);
  }

  it('rechaza conexión sin JWT válido', async () => {
    const socket = createWsClient(port);
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      socket.once('connect_error', done);
      socket.once('connect', () => socket.once('disconnect', done));
      setTimeout(done, 2000);
    });
    expect(socket.connected).toBe(false);
    socket.disconnect();
  });

  it('desconecta ADMIN sin tenantId válido', async () => {
    const socket = createWsClient(port, tokenOrphanAdmin);
    await waitForConnect(socket);
    await waitForDisconnect(socket);
    expect(socket.connected).toBe(false);
    socket.disconnect();
  });

  it('ADMIN tenant A recibe update de su device y no el de tenant B', async () => {
    const socketA = createWsClient(port, tokenAdminA);
    const socketB = createWsClient(port, tokenAdminB);
    await waitForConnect(socketA);
    await waitForConnect(socketB);

    const pendingA = onceEvent<unknown>(socketA, DEVICE_UPDATE_EVENT);
    void emitUpdate('device-ws-a', 'status_change');
    const envelopeA = await pendingA;
    assertDeviceUpdateEnvelope(envelopeA);
    expect((envelopeA as unknown as { device: { deviceId: string } }).device.deviceId).toBe('device-ws-a');

    await expectNoEvent(socketB, DEVICE_UPDATE_EVENT);

    socketA.disconnect();
    socketB.disconnect();
  });

  it('ADMIN tenant B recibe update de su device y no el de tenant A', async () => {
    const socketA = createWsClient(port, tokenAdminA);
    const socketB = createWsClient(port, tokenAdminB);
    await waitForConnect(socketA);
    await waitForConnect(socketB);

    const pendingB = onceEvent<unknown>(socketB, DEVICE_UPDATE_EVENT);
    void emitUpdate('device-ws-b', 'heartbeat');
    const envelopeB = await pendingB;
    assertDeviceUpdateEnvelope(envelopeB);
    expect((envelopeB as unknown as { device: { deviceId: string } }).device.deviceId).toBe('device-ws-b');

    await expectNoEvent(socketA, DEVICE_UPDATE_EVENT);

    socketA.disconnect();
    socketB.disconnect();
  });

  it('SUPERADMIN recibe updates de todos los tenants', async () => {
    const socket = createWsClient(port, tokenSuperAdmin);
    await waitForConnect(socket);

    const pendingA = onceEvent<unknown>(socket, DEVICE_UPDATE_EVENT);
    void emitUpdate('device-ws-a', 'approval');
    const envelopeA = await pendingA;
    assertDeviceUpdateEnvelope(envelopeA);
    expect((envelopeA as { reason: string }).reason).toBe('approval');

    const pendingB = onceEvent<unknown>(socket, DEVICE_UPDATE_EVENT);
    void emitUpdate('device-ws-b', 'ota');
    const envelopeB = await pendingB;
    assertDeviceUpdateEnvelope(envelopeB);
    expect((envelopeB as { reason: string }).reason).toBe('ota');

    socket.disconnect();
  });

  it('device sin tenantId solo llega a SUPERADMIN', async () => {
    const socketA = createWsClient(port, tokenAdminA);
    const socketSuper = createWsClient(port, tokenSuperAdmin);
    await waitForConnect(socketA);
    await waitForConnect(socketSuper);

    const pending = onceEvent<unknown>(socketSuper, DEVICE_UPDATE_EVENT);
    void emitUpdate('device-ws-unassigned', 'registration');
    const envelope = await pending;
    assertDeviceUpdateEnvelope(envelope);
    expect((envelope as unknown as { device: { deviceId: string } }).device.deviceId).toBe(
      'device-ws-unassigned',
    );

    await expectNoEvent(socketA, DEVICE_UPDATE_EVENT);

    socketA.disconnect();
    socketSuper.disconnect();
  });

  it('envelope es compatible con snapshot GET /devices', async () => {
    const socket = createWsClient(port, tokenAdminA);
    await waitForConnect(socket);

    const pending = onceEvent<Record<string, unknown>>(socket, DEVICE_UPDATE_EVENT);
    void emitUpdate('device-ws-a', 'config_change');
    const envelope = await pending;
    assertDeviceUpdateEnvelope(envelope);

    const rest = await request(app.getHttpServer())
      .get('/devices/device-ws-a')
      .set('Authorization', `Bearer ${tokenAdminA}`)
      .expect(200);

    const wsDevice = envelope.device as Record<string, unknown>;
    expect(wsDevice.deviceId).toBe(rest.body.deviceId);
    expect(wsDevice.tenantId).toBe(rest.body.tenantId);
    expect(wsDevice.status).toBe(rest.body.status);
    expect(wsDevice.isAllowed).toBe(rest.body.isAllowed);
    expect(envelope.updatedAt).toBe(new Date(rest.body.updatedAt).toISOString());

    socket.disconnect();
  });
});
