import { INestApplication } from '@nestjs/common';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import request from 'supertest';
import { createE2eApp, truncateUsers, truncateTenants, createUserInDb, createTenantInDb, loginUser } from './test-utils';
import { OperationalAlertSeverity, OperationalAlertType, Role } from '@prisma/client';

describe('Alerts (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let userToken: string;
  let tenantId: string;

  beforeAll(async () => {
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.operationalAlert.deleteMany({});
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantId = await createTenantInDb(prisma, { name: 'Alerts Tenant', slug: 'alerts-tenant' });

    await createUserInDb(prisma, {
      email: 'admin-alerts@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId,
    });
    await createUserInDb(prisma, {
      email: 'user-alerts@test.com',
      password: 'Pass123!',
      role: Role.USER,
    });

    adminToken = (await loginUser(app.getHttpServer(), 'admin-alerts@test.com', 'Admin123!')).accessToken;
    userToken = (await loginUser(app.getHttpServer(), 'user-alerts@test.com', 'Pass123!')).accessToken;
  });

  it('GET /alerts sin token → 401', async () => {
    await request(app.getHttpServer()).get('/alerts').expect(401);
  });

  it('GET /alerts con USER → 403', async () => {
    await request(app.getHttpServer())
      .get('/alerts')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(403);
  });

  it('GET /alerts con ADMIN → lista paginada', async () => {
    await prisma.operationalAlert.create({
      data: {
        type: OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
        severity: OperationalAlertSeverity.HIGH,
        message: 'Retry exhausted for reactor-001',
        entity: 'Device',
        entityId: 'reactor-001',
        tenantId,
      },
    });

    const res = await request(app.getHttpServer())
      .get('/alerts')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(res.body).toHaveProperty('data');
    expect(res.body).toHaveProperty('total');
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.total).toBeGreaterThanOrEqual(1);
  });

  it('GET /alerts?resolved=false devuelve solo activas', async () => {
    await prisma.operationalAlert.createMany({
      data: [
        {
          type: OperationalAlertType.DEVICE_UNAUTHORIZED,
          severity: OperationalAlertSeverity.HIGH,
          message: 'Unauthorized device',
          entity: 'Device',
          entityId: 'reactor-002',
          tenantId,
        },
        {
          type: OperationalAlertType.CONFIG_REJECTED,
          severity: OperationalAlertSeverity.MEDIUM,
          message: 'Config rejected',
          entity: 'Device',
          entityId: 'reactor-003',
          tenantId,
          resolvedAt: new Date(),
        },
      ],
    });

    const res = await request(app.getHttpServer())
      .get('/alerts?resolved=false')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(res.body.data.every((a: { resolvedAt: string | null }) => a.resolvedAt === null)).toBe(true);
  });

  it('PATCH /alerts/:id/resolve marca resolvedAt', async () => {
    const alert = await prisma.operationalAlert.create({
      data: {
        type: OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
        severity: OperationalAlertSeverity.HIGH,
        message: 'Retry exhausted',
        entity: 'Device',
        entityId: 'reactor-005',
        tenantId,
      },
    });

    const res = await request(app.getHttpServer())
      .patch(`/alerts/${alert.id}/resolve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(res.body.resolvedAt).toBeDefined();
    expect(res.body.resolvedByEmail).toBe('admin-alerts@test.com');
  });
});
