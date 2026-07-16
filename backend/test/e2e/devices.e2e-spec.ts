import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { createUserInDb, createTenantInDb, loginUser, truncateUsers, truncateTenants } from './test-utils';
import { Role } from '@prisma/client';

// ── MqttService mockeado — no conecta al broker real ────────────────────────

const mockMqttService = {
  publish: jest.fn(),
  onModuleInit: jest.fn(),
  onModuleDestroy: jest.fn(),
};

// ── Helper: crear app con MQTT mockeado ──────────────────────────────────────

async function createDevicesApp(): Promise<INestApplication> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(MqttService)
    .useValue(mockMqttService)
    .compile();

  const app = moduleFixture.createNestApplication();
  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  await app.init();
  return app;
}

// ── Factories de seed ────────────────────────────────────────────────────────

async function seedDevice(
  prisma: PrismaService,
  overrides: { deviceId?: string; isAllowed?: boolean; lastSeenAt?: Date; tenantId?: string } = {},
) {
  const deviceId = overrides.deviceId ?? 'reactor-e2e-001';
  return prisma.device.upsert({
    where: { deviceId },
    create: {
      deviceId,
      isAllowed: overrides.isAllowed ?? false,
      firstSeenAt: new Date(),
      lastSeenAt: overrides.lastSeenAt ?? new Date(),
      tenantId: overrides.tenantId ?? null,
    },
    update: {},
  });
}

async function seedDeviceWithConfig(prisma: PrismaService, deviceId = 'reactor-cfg-001', tenantId?: string) {
  await prisma.device.upsert({
    where: { deviceId },
    create: { deviceId, isAllowed: true, firstSeenAt: new Date(), lastSeenAt: new Date(), tenantId: tenantId ?? null },
    update: {},
  });
  await prisma.deviceConfig.upsert({
    where: { deviceId },
    create: { deviceId },
    update: {},
  });
  return deviceId;
}

// ── Suite ───────────────────────────────────────────────────────────────────

describe('Devices (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let userToken: string;
  let testTenantId: string;

  beforeAll(async () => {
    app = await createDevicesApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    // Limpiar en orden para respetar constraints FK
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    testTenantId = await createTenantInDb(prisma, { name: 'Devices Test', slug: 'devices-test' });
    await createUserInDb(prisma, {
      email: 'admin-d@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: testTenantId,
    });
    await createUserInDb(prisma, {
      email: 'user-d@test.com',
      password: 'Pass123!',
      role: Role.USER,
      tenantId: testTenantId,
    });

    adminToken = (await loginUser(app.getHttpServer(), 'admin-d@test.com', 'Admin123!')).accessToken;
    userToken  = (await loginUser(app.getHttpServer(), 'user-d@test.com', 'Pass123!')).accessToken;
  });

  // ── Auth & roles guard ─────────────────────────────────────────────────────

  describe('GET /devices', () => {
    it('sin token → 401', async () => {
      await request(app.getHttpServer()).get('/devices').expect(401);
    });

    it('con token USER → 403', async () => {
      await request(app.getHttpServer())
        .get('/devices')
        .set('Authorization', `Bearer ${userToken}`)
        .expect(403);
    });

    it('con token ADMIN → 200 y array', async () => {
      await seedDevice(prisma, { tenantId: testTenantId });

      const { body } = await request(app.getHttpServer())
        .get('/devices')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(Array.isArray(body)).toBe(true);
      expect(body.length).toBeGreaterThan(0);
    });

    it('cada device tiene status computado', async () => {
      // device reciente → ONLINE
      await seedDevice(prisma, { lastSeenAt: new Date(), tenantId: testTenantId });

      const { body } = await request(app.getHttpServer())
        .get('/devices')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(body[0]).toHaveProperty('status');
      expect(['ONLINE', 'STALE', 'OFFLINE', 'UPDATING']).toContain(body[0].status);
      expect(body[0]).not.toHaveProperty('deviceSecret');
      expect(body[0]).toHaveProperty('hasSecret');
    });
  });

  // ── GET /devices/:deviceId ─────────────────────────────────────────────────

  describe('GET /devices/:deviceId', () => {
    it('device existente → 200 con datos', async () => {
      await seedDevice(prisma, { deviceId: 'reactor-get-001', tenantId: testTenantId });

      const { body } = await request(app.getHttpServer())
        .get('/devices/reactor-get-001')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(body.deviceId).toBe('reactor-get-001');
    });

    it('device no existente → 404', async () => {
      await request(app.getHttpServer())
        .get('/devices/no-existe')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(404);
    });
  });

  // ── POST /devices/:deviceId/approve ────────────────────────────────────────

  describe('POST /devices/:deviceId/approve', () => {
    it('sin token → 401', async () => {
      await request(app.getHttpServer())
        .post('/devices/reactor-001/approve')
        .expect(401);
    });

    it('con USER → 403', async () => {
      await request(app.getHttpServer())
        .post('/devices/reactor-001/approve')
        .set('Authorization', `Bearer ${userToken}`)
        .expect(403);
    });

    it('device no existente → 404', async () => {
      await request(app.getHttpServer())
        .post('/devices/no-existe/approve')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(404);
    });

    it('aprueba un device pendiente y hace push de config por MQTT', async () => {
      await seedDevice(prisma, { deviceId: 'reactor-approve-001', isAllowed: false, tenantId: testTenantId });

      const { body } = await request(app.getHttpServer())
        .post('/devices/reactor-approve-001/approve')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      // El device debe estar aprobado en la respuesta
      expect(body.deviceId).toBe('reactor-approve-001');
      expect(body.isAllowed).toBe(true);

      // Debe haberse publicado la config en MQTT
      expect(mockMqttService.publish).toHaveBeenCalledWith(
        'reactor/reactor-approve-001/config',
        expect.stringContaining('"deviceId":"reactor-approve-001"'),
        expect.objectContaining({ retain: true }),
      );
    });

    it('devuelve config por defecto creada en la aprobación', async () => {
      await seedDevice(prisma, { deviceId: 'reactor-cfg-approve', isAllowed: false, tenantId: testTenantId });

      const { body } = await request(app.getHttpServer())
        .post('/devices/reactor-cfg-approve/approve')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(body.config).toBeDefined();
    });
  });

  // ── POST /devices/:deviceId/credentials/rotate ─────────────────────────────

  describe('POST /devices/:deviceId/credentials/rotate', () => {
    it('sin token → 401', async () => {
      await request(app.getHttpServer())
        .post('/devices/reactor-001/credentials/rotate')
        .expect(401);
    });

    it('con USER → 403', async () => {
      await request(app.getHttpServer())
        .post('/devices/reactor-001/credentials/rotate')
        .set('Authorization', `Bearer ${userToken}`)
        .expect(403);
    });

    it('device no existente → 404', async () => {
      await request(app.getHttpServer())
        .post('/devices/no-existe/credentials/rotate')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(404);
    });

    it('device no aprobado → 400', async () => {
      await seedDevice(prisma, { deviceId: 'reactor-pending', isAllowed: false, tenantId: testTenantId });

      await request(app.getHttpServer())
        .post('/devices/reactor-pending/credentials/rotate')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(400);
    });

    it('device aprobado → devuelve secret', async () => {
      await seedDevice(prisma, { deviceId: 'reactor-secret', isAllowed: true, tenantId: testTenantId });

      const { body } = await request(app.getHttpServer())
        .post('/devices/reactor-secret/credentials/rotate')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(body.deviceId).toBe('reactor-secret');
      expect(body.secret).toBeDefined();
      expect(body.secret.length).toBeGreaterThan(10);
    });
  });

  // ── POST /devices/:deviceId/revoke ─────────────────────────────────────────

  describe('POST /devices/:deviceId/revoke', () => {
    it('sin token → 401', async () => {
      await request(app.getHttpServer())
        .post('/devices/reactor-001/revoke')
        .expect(401);
    });

    it('con USER → 403', async () => {
      await request(app.getHttpServer())
        .post('/devices/reactor-001/revoke')
        .set('Authorization', `Bearer ${userToken}`)
        .expect(403);
    });

    it('device no existente → 404', async () => {
      await request(app.getHttpServer())
        .post('/devices/no-existe/revoke')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(404);
    });

    it('device aprobado → revoca acceso', async () => {
      await seedDevice(prisma, { deviceId: 'reactor-revoke', isAllowed: true, tenantId: testTenantId });

      const { body } = await request(app.getHttpServer())
        .post('/devices/reactor-revoke/revoke')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(body.deviceId).toBe('reactor-revoke');
      expect(body.isAllowed).toBe(false);
    });
  });

  // ── PATCH /devices/:deviceId/config ───────────────────────────────────────

  describe('PATCH /devices/:deviceId/config', () => {
    it('sin token → 401', async () => {
      await request(app.getHttpServer())
        .patch('/devices/reactor-001/config')
        .send({ telemetryIntervalMs: 10000 })
        .expect(401);
    });

    it('device no existente → 404', async () => {
      await request(app.getHttpServer())
        .patch('/devices/no-existe/config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ telemetryIntervalMs: 10000 })
        .expect(404);
    });

    it('actualiza config e incrementa configVersion', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-upd', testTenantId);

      const { body } = await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ telemetryIntervalMs: 10000 })
        .expect(200);

      expect(body.telemetryIntervalMs).toBe(10000);
      expect(body.configVersion).toBeGreaterThan(0);
    });

    it('config incoherente (targetTempC >= inactivationTempC) → 400', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-bad', testTenantId);

      await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ defaultTargetTempC: 90 }) // > defaultInactivationTempC=80 por defecto
        .expect(400);
    });

    it('campos no permitidos por el DTO son rechazados (whitelist)', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-wl', testTenantId);

      await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ campoDesconocido: 'hacker' })
        .expect(400);
    });

    it('adsChannel fuera de rango (0-3) → 400', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-range', testTenantId);

      await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ adsChannel: 5 })
        .expect(400);
    });

    it('sensorPhMin y sensorPhMax válidos → 200 y persiste valores', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-sensor-ph', testTenantId);

      const { body } = await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ sensorPhMin: 2.0, sensorPhMax: 12.0 })
        .expect(200);

      expect(body.sensorPhMin).toBe(2.0);
      expect(body.sensorPhMax).toBe(12.0);
    });

    it('sensorPhMin >= sensorPhMax → 400 (incoherencia de rango)', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-sensor-ph-bad', testTenantId);

      await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ sensorPhMin: 8.0, sensorPhMax: 6.0 })
        .expect(400);
    });

    it('rango pH de proceso fuera del rango sensor → 400', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-ph-range', testTenantId);

      // Primero configurar rango sensor estrecho
      await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ sensorPhMin: 4.0, sensorPhMax: 7.0 })
        .expect(200);

      // Intentar poner pH de proceso fuera del sensor (defaultPhMax=5.5 default, ok; pero defaultPhMin=3.0 fuera)
      await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ defaultPhMin: 3.0 }) // < sensorPhMin=4.0
        .expect(400);
    });

    it('tempRangeMin y tempRangeMax válidos → 200 y persiste valores', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-temp-range', testTenantId);

      const { body } = await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ tempRangeMin: 10.0, tempRangeMax: 130.0 })
        .expect(200);

      expect(body.tempRangeMin).toBe(10.0);
      expect(body.tempRangeMax).toBe(130.0);
    });

    it('tempRangeMin >= tempRangeMax → 400', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-temp-bad', testTenantId);

      await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ tempRangeMin: 100.0, tempRangeMax: 50.0 })
        .expect(400);
    });

    it('targetTempC fuera del rango sensor → 400', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-target-oor', testTenantId);

      // Primero ajustar rango sensor estrecho (10–80°C) y reducir inactivationTempC dentro del rango
      await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ tempRangeMin: 10.0, tempRangeMax: 80.0, defaultInactivationTempC: 75.0 })
        .expect(200);

      // targetTempC=90 > tempRangeMax=80 → incoherente
      await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ defaultTargetTempC: 90 })
        .expect(400);
    });

    it('shuntOhms y pumpMlPerStep válidos → 200', async () => {
      const deviceId = await seedDeviceWithConfig(prisma, 'reactor-cfg-hw-cal', testTenantId);

      const { body } = await request(app.getHttpServer())
        .patch(`/devices/${deviceId}/config`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ shuntOhms: 120.0, pumpMlPerStep: 0.25 })
        .expect(200);

      expect(body.shuntOhms).toBe(120.0);
      expect(body.pumpMlPerStep).toBe(0.25);
    });
  });

  // ── POST /devices/:deviceId/config/push ───────────────────────────────────

  describe('POST /devices/:deviceId/config/push', () => {
    it('device sin config → crea defaults y publica', async () => {
      await seedDevice(prisma, { deviceId: 'reactor-push-001', isAllowed: true, tenantId: testTenantId });

      const { body } = await request(app.getHttpServer())
        .post('/devices/reactor-push-001/config/push')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(body.pushed).toBe(true);
      expect(mockMqttService.publish).toHaveBeenCalledWith(
        'reactor/reactor-push-001/config',
        expect.stringContaining('"deviceId":"reactor-push-001"'),
        expect.objectContaining({ retain: true }),
      );
    });

    it('device no existente → 404', async () => {
      await request(app.getHttpServer())
        .post('/devices/no-existe/config/push')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(404);
    });
  });
});
