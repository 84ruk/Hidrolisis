import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Role, OperationalAlertSeverity, OperationalAlertType } from '@prisma/client';
import request from 'supertest';
import { AlertsService } from '../../src/alerts/alerts.service';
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

describe('operational alerts REST tenant isolation (019 e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let alertsService: AlertsService;

  let tenantAId: string;
  let tenantBId: string;
  let tokenAdminA: string;
  let tokenAdminB: string;
  let tokenSuperAdmin: string;
  let tokenOrphanAdmin: string;

  const DEVICE_A = 'ops-alert-dev-a';
  const DEVICE_B = 'ops-alert-dev-b';
  const DEVICE_ORPHAN = 'ops-alert-dev-orphan';

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
    alertsService = app.get(AlertsService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.operationalAlert.deleteMany({});
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantAId = await createTenantInDb(prisma, { name: 'Tenant A', slug: 'ops-alert-a' });
    tenantBId = await createTenantInDb(prisma, { name: 'Tenant B', slug: 'ops-alert-b' });

    await createUserInDb(prisma, {
      email: 'admin-a@ops-alert.test',
      password: PASSWORD,
      role: Role.ADMIN,
      tenantId: tenantAId,
    });
    await createUserInDb(prisma, {
      email: 'admin-b@ops-alert.test',
      password: PASSWORD,
      role: Role.ADMIN,
      tenantId: tenantBId,
    });
    await createUserInDb(prisma, {
      email: 'super@ops-alert.test',
      password: PASSWORD,
      role: Role.SUPERADMIN,
    });
    await createUserInDb(prisma, {
      email: 'orphan-admin@ops-alert.test',
      password: PASSWORD,
      role: Role.ADMIN,
    });

    tokenAdminA = (await loginUser(app.getHttpServer(), 'admin-a@ops-alert.test', PASSWORD)).accessToken;
    tokenAdminB = (await loginUser(app.getHttpServer(), 'admin-b@ops-alert.test', PASSWORD)).accessToken;
    tokenSuperAdmin = (await loginUser(app.getHttpServer(), 'super@ops-alert.test', PASSWORD)).accessToken;
    tokenOrphanAdmin = (
      await loginUser(app.getHttpServer(), 'orphan-admin@ops-alert.test', PASSWORD)
    ).accessToken;

    await seedDevice(prisma, DEVICE_A, tenantAId);
    await seedDevice(prisma, DEVICE_B, tenantBId);
    await seedDevice(prisma, DEVICE_ORPHAN, null);

    await prisma.operationalAlert.createMany({
      data: [
        {
          type: OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
          severity: OperationalAlertSeverity.HIGH,
          message: 'Alert tenant A',
          entity: 'Device',
          entityId: DEVICE_A,
          tenantId: tenantAId,
        },
        {
          type: OperationalAlertType.CONFIG_REJECTED,
          severity: OperationalAlertSeverity.MEDIUM,
          message: 'Alert tenant B',
          entity: 'Device',
          entityId: DEVICE_B,
          tenantId: tenantBId,
        },
        {
          type: OperationalAlertType.DEVICE_UNAUTHORIZED,
          severity: OperationalAlertSeverity.HIGH,
          message: 'Alert orphan device',
          entity: 'Device',
          entityId: DEVICE_ORPHAN,
          tenantId: null,
        },
      ],
    });
  });

  function auth(token?: string) {
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  describe('GET /alerts', () => {
    it('sin JWT → 401', async () => {
      await request(app.getHttpServer()).get('/alerts').expect(401);
    });

    it('ADMIN sin tenant → 403', async () => {
      await request(app.getHttpServer())
        .get('/alerts')
        .set(auth(tokenOrphanAdmin))
        .expect(403);
    });

    it('ADMIN A ve solo alertas de tenant A', async () => {
      const res = await request(app.getHttpServer())
        .get('/alerts')
        .set(auth(tokenAdminA))
        .expect(200);

      const messages = res.body.data.map((a: { message: string }) => a.message);
      expect(messages).toContain('Alert tenant A');
      expect(messages).not.toContain('Alert tenant B');
      expect(messages).not.toContain('Alert orphan device');
    });

    it('ADMIN B no ve alertas de tenant A', async () => {
      const res = await request(app.getHttpServer())
        .get('/alerts')
        .set(auth(tokenAdminB))
        .expect(200);

      const messages = res.body.data.map((a: { message: string }) => a.message);
      expect(messages).not.toContain('Alert tenant A');
      expect(messages).toContain('Alert tenant B');
    });

    it('SUPERADMIN ve alertas A, B y orphan', async () => {
      const res = await request(app.getHttpServer())
        .get('/alerts')
        .set(auth(tokenSuperAdmin))
        .expect(200);

      const messages = res.body.data.map((a: { message: string }) => a.message);
      expect(messages).toContain('Alert tenant A');
      expect(messages).toContain('Alert tenant B');
      expect(messages).toContain('Alert orphan device');
    });

    it('alerta legacy sin tenantId se filtra por device tenant', async () => {
      await prisma.operationalAlert.create({
        data: {
          type: OperationalAlertType.MAC_CONFLICT,
          severity: OperationalAlertSeverity.HIGH,
          message: 'Legacy alert A',
          entity: 'Device',
          entityId: DEVICE_A,
          tenantId: null,
        },
      });

      const resA = await request(app.getHttpServer())
        .get('/alerts')
        .set(auth(tokenAdminA))
        .expect(200);
      expect(resA.body.data.some((a: { message: string }) => a.message === 'Legacy alert A')).toBe(
        true,
      );

      const resB = await request(app.getHttpServer())
        .get('/alerts')
        .set(auth(tokenAdminB))
        .expect(200);
      expect(resB.body.data.some((a: { message: string }) => a.message === 'Legacy alert A')).toBe(
        false,
      );
    });
  });

  describe('PATCH /alerts/:id/resolve', () => {
    it('ADMIN A no puede resolver alerta de tenant B → 404', async () => {
      const alertB = await prisma.operationalAlert.findFirst({
        where: { tenantId: tenantBId },
      });
      expect(alertB).toBeTruthy();

      await request(app.getHttpServer())
        .patch(`/alerts/${alertB!.id}/resolve`)
        .set(auth(tokenAdminA))
        .expect(404);
    });
  });

  describe('AlertsService.raise()', () => {
    it('persiste tenantId desde Device.tenantId', async () => {
      const alert = await alertsService.raise({
        type: OperationalAlertType.CONFIG_REJECTED,
        severity: OperationalAlertSeverity.MEDIUM,
        message: 'Raised with tenant',
        entity: 'Device',
        entityId: DEVICE_A,
      });

      expect(alert).toBeTruthy();
      expect(alert!.tenantId).toBe(tenantAId);
    });
  });

  describe('Devices mutations cross-tenant', () => {
    it('ADMIN A no puede revocar device de tenant B → 404', async () => {
      await request(app.getHttpServer())
        .post(`/devices/${DEVICE_B}/revoke`)
        .set(auth(tokenAdminA))
        .expect(404);
    });

    it('ADMIN A no puede aprobar device de tenant B → 404', async () => {
      await prisma.device.update({
        where: { deviceId: DEVICE_B },
        data: { isAllowed: false },
      });

      await request(app.getHttpServer())
        .post(`/devices/${DEVICE_B}/approve`)
        .set(auth(tokenAdminA))
        .expect(404);
    });
  });
});
