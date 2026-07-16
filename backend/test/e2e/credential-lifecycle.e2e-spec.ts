/**
 * E2E 020-F4 C6 — credential lifecycle
 *
 * Postgres local: localhost:5434 / reactor_db_test / hidrolisis-db-test
 * MQTT: publisher mock (MqttService.publish) — no EMQX cloud, no Mosquitto passwd.
 * Auth dual-hash: POST /mqtt/auth real → Nest → Prisma.
 */
import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { EmqxApiService } from '../../src/emqx/emqx-api.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import { CredentialLifecycleService } from '../../src/credential-lifecycle/credential-lifecycle.service';
import { MosquittoLocalService } from '../../src/mqtt/mosquitto-local.service';
import request from 'supertest';
import { Role, CredentialRotationStatus } from '@prisma/client';
import * as argon2 from 'argon2';
import {
  createUserInDb,
  createTenantInDb,
  loginUser,
  truncateUsers,
  truncateTenants,
} from './test-utils';

const DEVICE = 'reactor-life-e2e';
const SECRET_A = 'current-secret-aaaaaaaaaaaaaaaa';
const HTTP_AUTH = 'e2e-mqtt-http-auth-secret-min-32chars!!';

type PublishCall = [string, string, { qos?: number; retain?: boolean }?];

function parsePrepareFromMock(publish: jest.Mock): { rotationId: string; password: string } {
  const calls = (publish.mock.calls as PublishCall[]).filter((c) =>
    String(c[0]).endsWith('/credentials/prepare'),
  );
  expect(calls.length).toBeGreaterThan(0);
  const payload = JSON.parse(calls[calls.length - 1][1]);
  expect(payload.rotationId).toMatch(/^[a-f0-9]{32}$/);
  expect(typeof payload.password).toBe('string');
  expect(payload.password.length).toBeGreaterThan(8);
  return payload;
}

function countTopic(publish: jest.Mock, suffix: string): number {
  return (publish.mock.calls as PublishCall[]).filter((c) =>
    String(c[0]).endsWith(suffix),
  ).length;
}

function assertNoSecrets(body: unknown): void {
  const raw = JSON.stringify(body);
  expect(raw).not.toMatch(/argon2/i);
  expect(raw).not.toContain(SECRET_A);
  expect(body as object).not.toHaveProperty('password');
  expect(body as object).not.toHaveProperty('pendingSecretHash');
  expect(body as object).not.toHaveProperty('deviceSecret');
}

async function mqttAuth(
  server: any,
  username: string,
  password: string,
): Promise<{ result: 'allow' | 'deny' }> {
  const res = await request(server)
    .post('/mqtt/auth')
    .set('Authorization', `Bearer ${HTTP_AUTH}`)
    .send({ username, password })
    .expect(200);
  return res.body;
}

describe('Credential lifecycle E2E (C6) — flag disabled', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let tenantId: string;
  const mockPublish = jest.fn();

  beforeAll(async () => {
    process.env.CREDENTIAL_LIFECYCLE_ENABLED = 'false';
    process.env.MQTT_HTTP_AUTH_SECRET = HTTP_AUTH;

    const { AppModule } = await import('../../src/app.module');
    const { Test } = await import('@nestjs/testing');
    const { ValidationPipe } = await import('@nestjs/common');
    const cookieParser = (await import('cookie-parser')).default;

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MqttService)
      .useValue({
        publish: mockPublish,
        onModuleInit: jest.fn(),
        onModuleDestroy: jest.fn(),
      })
      .overrideProvider(EmqxApiService)
      .useValue({ syncDeviceUser: jest.fn(), deleteDeviceUser: jest.fn() })
      .overrideProvider(MosquittoLocalService)
      .useValue({ syncDeviceUser: jest.fn(), removeDeviceUser: jest.fn() })
      .compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    mockPublish.mockClear();
    await prisma.deviceCredentialRotation.deleteMany({});
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({});
    await prisma.auditLog.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantId = await createTenantInDb(prisma, { name: 'Life Off', slug: 'life-off' });
    await createUserInDb(prisma, {
      email: 'life-off-admin@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId,
    });
    adminToken = (await loginUser(app.getHttpServer(), 'life-off-admin@test.com', 'Admin123!'))
      .accessToken;

    await prisma.device.create({
      data: {
        deviceId: DEVICE,
        isAllowed: true,
        tenantId,
        deviceSecret: await argon2.hash(SECRET_A),
        firstSeenAt: new Date(),
      },
    });
  });

  it('1. flag off bloquea start nuevo', async () => {
    const res = await request(app.getHttpServer())
      .post(`/devices/${DEVICE}/credentials/lifecycle/start`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(403);
    expect(res.body.message?.code ?? res.body.code ?? res.body.message).toBeTruthy();
    expect(mockPublish).not.toHaveBeenCalled();
  });
});

describe('Credential lifecycle E2E (C6) — enabled', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let lifecycle: CredentialLifecycleService;
  let ownerToken: string;
  let otherToken: string;
  let tenantOwner: string;
  let tenantOther: string;
  const mockPublish = jest.fn();

  beforeAll(async () => {
    process.env.CREDENTIAL_LIFECYCLE_ENABLED = 'true';
    process.env.MQTT_HTTP_AUTH_SECRET = HTTP_AUTH;

    const { AppModule } = await import('../../src/app.module');
    const { Test } = await import('@nestjs/testing');
    const { ValidationPipe } = await import('@nestjs/common');
    const cookieParser = (await import('cookie-parser')).default;

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MqttService)
      .useValue({
        publish: mockPublish,
        onModuleInit: jest.fn(),
        onModuleDestroy: jest.fn(),
      })
      .overrideProvider(EmqxApiService)
      .useValue({ syncDeviceUser: jest.fn(), deleteDeviceUser: jest.fn() })
      .overrideProvider(MosquittoLocalService)
      .useValue({ syncDeviceUser: jest.fn(), removeDeviceUser: jest.fn() })
      .compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    prisma = app.get(PrismaService);
    lifecycle = app.get(CredentialLifecycleService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    mockPublish.mockClear();
    await prisma.deviceCredentialRotation.deleteMany({});
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({});
    await prisma.auditLog.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantOwner = await createTenantInDb(prisma, { name: 'Life Owner', slug: 'life-owner' });
    tenantOther = await createTenantInDb(prisma, { name: 'Life Other', slug: 'life-other' });

    await createUserInDb(prisma, {
      email: 'life-owner@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: tenantOwner,
    });
    await createUserInDb(prisma, {
      email: 'life-other@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: tenantOther,
    });
    ownerToken = (await loginUser(app.getHttpServer(), 'life-owner@test.com', 'Admin123!'))
      .accessToken;
    otherToken = (await loginUser(app.getHttpServer(), 'life-other@test.com', 'Admin123!'))
      .accessToken;

    await prisma.device.create({
      data: {
        deviceId: DEVICE,
        isAllowed: true,
        tenantId: tenantOwner,
        deviceSecret: await argon2.hash(SECRET_A),
        firstSeenAt: new Date(),
      },
    });
  });

  async function startLifecycle(): Promise<{
    rotationId: string;
    status: string;
    password: string;
  }> {
    const res = await request(app.getHttpServer())
      .post(`/devices/${DEVICE}/credentials/lifecycle/start`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    assertNoSecrets(res.body);
    const prep = parsePrepareFromMock(mockPublish);
    expect(prep.rotationId).toBe(res.body.rotationId);
    return {
      rotationId: res.body.rotationId,
      status: res.body.status,
      password: prep.password,
    };
  }

  it('2. ADMIN dueño inicia y recibe rotationId/status sin password/hash', async () => {
    const started = await startLifecycle();
    expect(started.status).toBe('pending_device_save');
    expect(started.rotationId).toHaveLength(32);
    expect(countTopic(mockPublish, '/credentials/prepare')).toBe(1);
    const qosCall = (mockPublish.mock.calls as PublishCall[]).find((c) =>
      String(c[0]).endsWith('/credentials/prepare'),
    )!;
    expect(qosCall[2]).toEqual({ qos: 1, retain: false });
  });

  it('3. ADMIN de otro tenant no puede start/status/abort', async () => {
    await startLifecycle();

    await request(app.getHttpServer())
      .post(`/devices/${DEVICE}/credentials/lifecycle/start`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/devices/${DEVICE}/credentials/lifecycle`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .post(`/devices/${DEVICE}/credentials/lifecycle/abort`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);
  });

  it('4. start duplicado conserva un único rotationId', async () => {
    const first = await startLifecycle();
    const second = await request(app.getHttpServer())
      .post(`/devices/${DEVICE}/credentials/lifecycle/start`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(second.body.rotationId).toBe(first.rotationId);
    expect(second.body.resumed).toBe(true);
    expect(countTopic(mockPublish, '/credentials/prepare')).toBe(1);

    const active = await prisma.deviceCredentialRotation.count({
      where: {
        status: {
          in: [
            CredentialRotationStatus.pending_delivery,
            CredentialRotationStatus.pending_device_save,
            CredentialRotationStatus.pending_broker_cutover,
            CredentialRotationStatus.pending_proof,
            CredentialRotationStatus.pending_finalize,
          ],
        },
      },
    });
    expect(active).toBe(1);
  });

  it('5. auth pending se rechaza en pending_device_save; current sigue ok', async () => {
    const started = await startLifecycle();
    expect(started.status).toBe('pending_device_save');

    const pendingDeny = await mqttAuth(app.getHttpServer(), DEVICE, started.password);
    expect(pendingDeny).toEqual({ result: 'deny' });

    const currentOk = await mqttAuth(app.getHttpServer(), DEVICE, SECRET_A);
    expect(currentOk).toEqual({ result: 'allow' });
  });

  it('6–7. saved→commit→auth→connected→HB→finalize→finalized promueve B', async () => {
    const started = await startLifecycle();

    await lifecycle.handleSaved(DEVICE, started.rotationId, 'saved');
    expect(countTopic(mockPublish, '/credentials/commit')).toBe(1);

    const rowAfterSaved = await prisma.deviceCredentialRotation.findUnique({
      where: { rotationId: started.rotationId },
    });
    expect(rowAfterSaved?.status).toBe(CredentialRotationStatus.pending_proof);

    const pendingAllow = await mqttAuth(app.getHttpServer(), DEVICE, started.password);
    expect(pendingAllow).toEqual({ result: 'allow' });

    const afterAuth = await prisma.deviceCredentialRotation.findUnique({
      where: { rotationId: started.rotationId },
    });
    expect(afterAuth?.pendingAuthAt).toBeInstanceOf(Date);

    await lifecycle.handleConnected(DEVICE, started.rotationId);
    const afterConn = await prisma.deviceCredentialRotation.findUnique({
      where: { rotationId: started.rotationId },
    });
    expect(afterConn?.connectedAt).toBeInstanceOf(Date);
    expect(afterConn!.connectedAt!.getTime()).toBeGreaterThanOrEqual(
      afterConn!.pendingAuthAt!.getTime(),
    );

    const hbAt = new Date(afterConn!.connectedAt!.getTime() + 1000);
    await lifecycle.handleProofHeartbeat(DEVICE, hbAt);
    expect(countTopic(mockPublish, '/credentials/finalize')).toBe(1);

    const afterProof = await prisma.deviceCredentialRotation.findUnique({
      where: { rotationId: started.rotationId },
    });
    expect(afterProof?.status).toBe(CredentialRotationStatus.pending_finalize);

    // Ambos hashes vigentes durante pending_finalize
    expect(await mqttAuth(app.getHttpServer(), DEVICE, SECRET_A)).toEqual({ result: 'allow' });
    expect(await mqttAuth(app.getHttpServer(), DEVICE, started.password)).toEqual({
      result: 'allow',
    });

    await lifecycle.handleFinalized(DEVICE, started.rotationId);

    const done = await prisma.deviceCredentialRotation.findUnique({
      where: { rotationId: started.rotationId },
    });
    expect(done?.status).toBe(CredentialRotationStatus.completed);
    expect(done?.pendingSecretHash).toBeNull();

    const device = await prisma.device.findUnique({ where: { deviceId: DEVICE } });
    expect(await argon2.verify(device!.deviceSecret!, started.password)).toBe(true);
    expect(await argon2.verify(device!.deviceSecret!, SECRET_A)).toBe(false);

    // Solo B vigente
    expect(await mqttAuth(app.getHttpServer(), DEVICE, started.password)).toEqual({
      result: 'allow',
    });
    expect(await mqttAuth(app.getHttpServer(), DEVICE, SECRET_A)).toEqual({ result: 'deny' });
  });

  it('8. heartbeat viejo, connected fuera de orden y finalize duplicado no corrompen', async () => {
    const started = await startLifecycle();
    await lifecycle.handleSaved(DEVICE, started.rotationId, 'saved');

    // connected antes de pendingAuthAt
    const earlyConn = await lifecycle.handleConnected(DEVICE, started.rotationId);
    expect(earlyConn.changed).toBe(false);

    await mqttAuth(app.getHttpServer(), DEVICE, started.password);
    await lifecycle.handleConnected(DEVICE, started.rotationId);
    const row = await prisma.deviceCredentialRotation.findUnique({
      where: { rotationId: started.rotationId },
    });

    // HB viejo (≤ connectedAt)
    const oldHb = await lifecycle.handleProofHeartbeat(
      DEVICE,
      new Date(row!.connectedAt!.getTime() - 1),
    );
    expect(oldHb.changed).toBe(false);
    expect(countTopic(mockPublish, '/credentials/finalize')).toBe(0);

    const okHb = await lifecycle.handleProofHeartbeat(
      DEVICE,
      new Date(row!.connectedAt!.getTime() + 5),
    );
    expect(okHb.status).toBe('pending_finalize');

    await lifecycle.handleFinalized(DEVICE, started.rotationId);
    const dup = await lifecycle.handleFinalized(DEVICE, started.rotationId);
    expect(dup.changed).toBe(false);
    expect(dup.status).toBe('completed');

    const device = await prisma.device.findUnique({ where: { deviceId: DEVICE } });
    expect(await argon2.verify(device!.deviceSecret!, started.password)).toBe(true);
  });

  it('9. abort pre-finalize conserva A; abort en pending_finalize se rechaza', async () => {
    const started = await startLifecycle();
    await lifecycle.handleSaved(DEVICE, started.rotationId, 'saved');

    const abortRes = await request(app.getHttpServer())
      .post(`/devices/${DEVICE}/credentials/lifecycle/abort`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(abortRes.body.status).toBe('aborted');
    assertNoSecrets(abortRes.body);

    const device = await prisma.device.findUnique({ where: { deviceId: DEVICE } });
    expect(await argon2.verify(device!.deviceSecret!, SECRET_A)).toBe(true);

    // Nueva rotación hasta pending_finalize
    mockPublish.mockClear();
    const again = await startLifecycle();
    await lifecycle.handleSaved(DEVICE, again.rotationId, 'saved');
    await mqttAuth(app.getHttpServer(), DEVICE, again.password);
    await lifecycle.handleConnected(DEVICE, again.rotationId);
    const row = await prisma.deviceCredentialRotation.findUnique({
      where: { rotationId: again.rotationId },
    });
    await lifecycle.handleProofHeartbeat(
      DEVICE,
      new Date(row!.connectedAt!.getTime() + 10),
    );
    expect(
      (await prisma.deviceCredentialRotation.findUnique({ where: { rotationId: again.rotationId } }))
        ?.status,
    ).toBe(CredentialRotationStatus.pending_finalize);

    await request(app.getHttpServer())
      .post(`/devices/${DEVICE}/credentials/lifecycle/abort`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(409);

    // A intacta hasta finalized (aún no promovido)
    const still = await prisma.device.findUnique({ where: { deviceId: DEVICE } });
    expect(await argon2.verify(still!.deviceSecret!, SECRET_A)).toBe(true);
  });

  it('10. hard-rotate público responde 410', async () => {
    const res = await request(app.getHttpServer())
      .post(`/devices/${DEVICE}/credentials/rotate`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(410);
    expect(res.body.code ?? res.body.message?.code).toBeTruthy();
    const code = res.body.code ?? res.body.message?.code ?? JSON.stringify(res.body);
    expect(String(code)).toMatch(/HARD_ROTATE|GONE|disabled/i);
  });

  it('10b. ruta legacy F4-B POST …/rotate-credentials ya no existe', async () => {
    await request(app.getHttpServer())
      .post(`/devices/${DEVICE}/rotate-credentials`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(404);
  });

  it('11. recovery pending_finalize reintenta finalize sin plaintext', async () => {
    const started = await startLifecycle();
    await lifecycle.handleSaved(DEVICE, started.rotationId, 'saved');
    await mqttAuth(app.getHttpServer(), DEVICE, started.password);
    await lifecycle.handleConnected(DEVICE, started.rotationId);
    const row = await prisma.deviceCredentialRotation.findUnique({
      where: { rotationId: started.rotationId },
    });
    await lifecycle.handleProofHeartbeat(
      DEVICE,
      new Date(row!.connectedAt!.getTime() + 20),
    );

    // Simula crash: estado pending_finalize sin finalizePublishedAt
    await prisma.deviceCredentialRotation.update({
      where: { rotationId: started.rotationId },
      data: { finalizePublishedAt: null },
    });
    mockPublish.mockClear();

    const recovered = await lifecycle.handleProofHeartbeat(DEVICE, new Date());
    expect(recovered.changed).toBe(true);
    expect(recovered.status).toBe('pending_finalize');
    expect(countTopic(mockPublish, '/credentials/finalize')).toBe(1);
    // No prepare (no plaintext)
    expect(countTopic(mockPublish, '/credentials/prepare')).toBe(0);

    const payloads = (mockPublish.mock.calls as PublishCall[])
      .filter((c) => String(c[0]).endsWith('/credentials/finalize'))
      .map((c) => JSON.parse(c[1]));
    expect(payloads[0]).toEqual({ rotationId: started.rotationId });
    expect(JSON.stringify(payloads)).not.toContain(started.password);
  });

  it('12. unique parcial: starts concurrentes dejan una sola rotación activa', async () => {
    const [a, b] = await Promise.all([
      request(app.getHttpServer())
        .post(`/devices/${DEVICE}/credentials/lifecycle/start`)
        .set('Authorization', `Bearer ${ownerToken}`),
      request(app.getHttpServer())
        .post(`/devices/${DEVICE}/credentials/lifecycle/start`)
        .set('Authorization', `Bearer ${ownerToken}`),
    ]);

    expect([a.status, b.status].every((s) => s === 200)).toBe(true);
    expect(a.body.rotationId).toBe(b.body.rotationId);

    const active = await prisma.deviceCredentialRotation.count({
      where: {
        device: { deviceId: DEVICE },
        status: {
          in: [
            CredentialRotationStatus.pending_delivery,
            CredentialRotationStatus.pending_device_save,
            CredentialRotationStatus.pending_broker_cutover,
            CredentialRotationStatus.pending_proof,
            CredentialRotationStatus.pending_finalize,
          ],
        },
      },
    });
    expect(active).toBe(1);
    // Como máximo un prepare con plaintext
    expect(countTopic(mockPublish, '/credentials/prepare')).toBeLessThanOrEqual(1);
  });
});
