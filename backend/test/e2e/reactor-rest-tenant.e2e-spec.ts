import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Role, ReactorState } from '@prisma/client';
import request from 'supertest';
import {
  createE2eApp,
  createUserInDb,
  createTenantInDb,
  loginUser,
  truncateUsers,
  truncateTenants,
} from './test-utils';

const PASSWORD = 'TestPass123!';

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

async function seedTelemetry(prisma: PrismaService, deviceId: string, tag: string): Promise<string> {
  const reading = await prisma.telemetryReading.create({
    data: {
      deviceId,
      tempC: 55,
      pH: 4.5,
      reactorState: ReactorState.REACTION,
    },
  });
  return `${tag}-${reading.id}`;
}

async function seedAlarm(prisma: PrismaService, deviceId: string, message: string): Promise<string> {
  const alarm = await prisma.reactorAlarm.create({
    data: {
      deviceId,
      message,
      type: 'GENERIC',
      severity: 'WARNING',
    },
  });
  return alarm.id;
}

describe('reactor REST tenant isolation (018 e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let tenantAId: string;
  let tenantBId: string;
  let tokenAdminA: string;
  let tokenAdminB: string;
  let tokenSuperAdmin: string;
  let tokenOrphanAdmin: string;

  const DEVICE_A = 'reactor-rest-a';
  const DEVICE_B = 'reactor-rest-b';
  const DEVICE_ORPHAN = 'reactor-rest-orphan';

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.telemetryReading.deleteMany({});
    await prisma.reactorAlarm.deleteMany({});
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantAId = await createTenantInDb(prisma, { name: 'Tenant A', slug: 'reactor-rest-a' });
    tenantBId = await createTenantInDb(prisma, { name: 'Tenant B', slug: 'reactor-rest-b' });

    await createUserInDb(prisma, {
      email: 'admin-a@reactor-rest.test',
      password: PASSWORD,
      role: Role.ADMIN,
      tenantId: tenantAId,
    });
    await createUserInDb(prisma, {
      email: 'admin-b@reactor-rest.test',
      password: PASSWORD,
      role: Role.ADMIN,
      tenantId: tenantBId,
    });
    await createUserInDb(prisma, {
      email: 'super@reactor-rest.test',
      password: PASSWORD,
      role: Role.SUPERADMIN,
    });
    await createUserInDb(prisma, {
      email: 'orphan-admin@reactor-rest.test',
      password: PASSWORD,
      role: Role.ADMIN,
      tenantId: undefined,
    });

    const loginA = await loginUser(app.getHttpServer(), 'admin-a@reactor-rest.test', PASSWORD);
    const loginB = await loginUser(app.getHttpServer(), 'admin-b@reactor-rest.test', PASSWORD);
    const loginSa = await loginUser(app.getHttpServer(), 'super@reactor-rest.test', PASSWORD);
    const loginOrphan = await loginUser(
      app.getHttpServer(),
      'orphan-admin@reactor-rest.test',
      PASSWORD,
    );

    tokenAdminA = loginA.accessToken;
    tokenAdminB = loginB.accessToken;
    tokenSuperAdmin = loginSa.accessToken;
    tokenOrphanAdmin = loginOrphan.accessToken;

    await seedDevice(prisma, DEVICE_A, tenantAId);
    await seedDevice(prisma, DEVICE_B, tenantBId);
    await seedDevice(prisma, DEVICE_ORPHAN, null);

    await seedTelemetry(prisma, DEVICE_A, 'tel-a');
    await seedTelemetry(prisma, DEVICE_B, 'tel-b');
    await seedTelemetry(prisma, DEVICE_ORPHAN, 'tel-orphan');

    await seedAlarm(prisma, DEVICE_A, 'alarm-a');
    await seedAlarm(prisma, DEVICE_B, 'alarm-b');
    await seedAlarm(prisma, DEVICE_ORPHAN, 'alarm-orphan');
  });

  function auth(token?: string) {
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  describe('GET /reactor/telemetry', () => {
    it('sin JWT → 401', async () => {
      await request(app.getHttpServer()).get('/reactor/telemetry').expect(401);
    });

    it('ADMIN sin tenant → 403', async () => {
      await request(app.getHttpServer())
        .get('/reactor/telemetry')
        .set(auth(tokenOrphanAdmin))
        .expect(403);
    });

    it('ADMIN A ve solo telemetría de tenant A', async () => {
      const res = await request(app.getHttpServer())
        .get('/reactor/telemetry')
        .set(auth(tokenAdminA))
        .expect(200);

      const deviceIds = [...new Set(res.body.map((r: { deviceId: string }) => r.deviceId))];
      expect(deviceIds).toEqual([DEVICE_A]);
    });

    it('ADMIN B no ve telemetría de tenant A', async () => {
      const res = await request(app.getHttpServer())
        .get('/reactor/telemetry')
        .set(auth(tokenAdminB))
        .expect(200);

      const deviceIds = res.body.map((r: { deviceId: string }) => r.deviceId);
      expect(deviceIds).not.toContain(DEVICE_A);
    });

    it('SUPERADMIN ve telemetría de A, B y orphan', async () => {
      const res = await request(app.getHttpServer())
        .get('/reactor/telemetry')
        .set(auth(tokenSuperAdmin))
        .expect(200);

      const deviceIds = [...new Set(res.body.map((r: { deviceId: string }) => r.deviceId))];
      expect(deviceIds.sort()).toEqual([DEVICE_A, DEVICE_B, DEVICE_ORPHAN].sort());
    });

    it('ADMIN A con deviceId ajeno → 404', async () => {
      await request(app.getHttpServer())
        .get(`/reactor/telemetry?deviceId=${DEVICE_B}`)
        .set(auth(tokenAdminA))
        .expect(404);
    });
  });

  describe('GET /reactor/alarms', () => {
    it('ADMIN A ve solo alarmas de tenant A', async () => {
      const res = await request(app.getHttpServer())
        .get('/reactor/alarms')
        .set(auth(tokenAdminA))
        .expect(200);

      const deviceIds = [...new Set(res.body.map((a: { deviceId: string }) => a.deviceId))];
      expect(deviceIds).toEqual([DEVICE_A]);
    });

    it('ADMIN B no ve alarmas de tenant A', async () => {
      const res = await request(app.getHttpServer())
        .get('/reactor/alarms')
        .set(auth(tokenAdminB))
        .expect(200);

      const deviceIds = res.body.map((a: { deviceId: string }) => a.deviceId);
      expect(deviceIds).not.toContain(DEVICE_A);
    });

    it('SUPERADMIN ve alarmas de A, B y orphan', async () => {
      const res = await request(app.getHttpServer())
        .get('/reactor/alarms')
        .set(auth(tokenSuperAdmin))
        .expect(200);

      const deviceIds = [...new Set(res.body.map((a: { deviceId: string }) => a.deviceId))];
      expect(deviceIds.sort()).toEqual([DEVICE_A, DEVICE_B, DEVICE_ORPHAN].sort());
    });
  });

  describe('GET /reactor/devices', () => {
    it('device sin tenant solo visible para SUPERADMIN', async () => {
      const resAdminA = await request(app.getHttpServer())
        .get('/reactor/devices')
        .set(auth(tokenAdminA))
        .expect(200);
      expect(resAdminA.body).toEqual([DEVICE_A]);

      const resSuper = await request(app.getHttpServer())
        .get('/reactor/devices')
        .set(auth(tokenSuperAdmin))
        .expect(200);
      expect(resSuper.body.sort()).toEqual([DEVICE_A, DEVICE_B, DEVICE_ORPHAN].sort());
    });
  });

  describe('PATCH /reactor/alarms/:id/resolve', () => {
    it('ADMIN A no puede resolver alarma de tenant B (404)', async () => {
      const alarmB = await prisma.reactorAlarm.findFirst({
        where: { deviceId: DEVICE_B, resolvedAt: null },
      });
      expect(alarmB).toBeTruthy();

      await request(app.getHttpServer())
        .patch(`/reactor/alarms/${alarmB!.id}/resolve`)
        .set(auth(tokenAdminA))
        .expect(404);
    });
  });

  describe('POST /reactor/command', () => {
    it('ADMIN A no puede enviar comando a device de tenant B (404)', async () => {
      await request(app.getHttpServer())
        .post('/reactor/command')
        .set(auth(tokenAdminA))
        .send({ deviceId: DEVICE_B, command: 'stop' })
        .expect(404);
    });
  });
});
