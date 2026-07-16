import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Role } from '@prisma/client';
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

describe('audit REST tenant isolation (019 F3 e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let tenantAId: string;
  let tenantBId: string;
  let tokenAdminA: string;
  let tokenAdminB: string;
  let tokenSuperAdmin: string;
  let tokenOrphanAdmin: string;

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.auditLog.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantAId = await createTenantInDb(prisma, { name: 'Tenant A', slug: 'audit-a' });
    tenantBId = await createTenantInDb(prisma, { name: 'Tenant B', slug: 'audit-b' });

    await createUserInDb(prisma, {
      email: 'admin-a@audit.test',
      password: PASSWORD,
      role: Role.ADMIN,
      tenantId: tenantAId,
    });
    await createUserInDb(prisma, {
      email: 'admin-b@audit.test',
      password: PASSWORD,
      role: Role.ADMIN,
      tenantId: tenantBId,
    });
    await createUserInDb(prisma, {
      email: 'super@audit.test',
      password: PASSWORD,
      role: Role.SUPERADMIN,
    });
    await createUserInDb(prisma, {
      email: 'orphan-admin@audit.test',
      password: PASSWORD,
      role: Role.ADMIN,
    });

    tokenAdminA = (await loginUser(app.getHttpServer(), 'admin-a@audit.test', PASSWORD)).accessToken;
    tokenAdminB = (await loginUser(app.getHttpServer(), 'admin-b@audit.test', PASSWORD)).accessToken;
    tokenSuperAdmin = (await loginUser(app.getHttpServer(), 'super@audit.test', PASSWORD)).accessToken;
    tokenOrphanAdmin = (
      await loginUser(app.getHttpServer(), 'orphan-admin@audit.test', PASSWORD)
    ).accessToken;

    await prisma.auditLog.createMany({
      data: [
        {
          action: 'device.approve',
          entity: 'Device',
          entityId: 'dev-a',
          actorEmail: 'admin-a@audit.test',
          tenantId: tenantAId,
        },
        {
          action: 'device.approve',
          entity: 'Device',
          entityId: 'dev-b',
          actorEmail: 'admin-b@audit.test',
          tenantId: tenantBId,
        },
        {
          action: 'device.config.ack',
          entity: 'Device',
          entityId: 'dev-orphan',
          tenantId: null,
        },
      ],
    });
  });

  function auth(token?: string) {
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  it('sin JWT → 401', async () => {
    await request(app.getHttpServer()).get('/audit').expect(401);
  });

  it('ADMIN sin tenant → 403', async () => {
    await request(app.getHttpServer())
      .get('/audit')
      .set(auth(tokenOrphanAdmin))
      .expect(403);
  });

  it('ADMIN A ve solo logs de tenant A', async () => {
    const res = await request(app.getHttpServer())
      .get('/audit')
      .set(auth(tokenAdminA))
      .expect(200);

    const entityIds = res.body.data.map((l: { entityId: string }) => l.entityId);
    expect(entityIds).toContain('dev-a');
    expect(entityIds).not.toContain('dev-b');
    expect(entityIds).not.toContain('dev-orphan');
  });

  it('ADMIN B no ve logs de tenant A', async () => {
    const res = await request(app.getHttpServer())
      .get('/audit')
      .set(auth(tokenAdminB))
      .expect(200);

    const entityIds = res.body.data.map((l: { entityId: string }) => l.entityId);
    expect(entityIds).not.toContain('dev-a');
    expect(entityIds).toContain('dev-b');
  });

  it('SUPERADMIN ve logs A, B y legacy sin tenantId', async () => {
    const res = await request(app.getHttpServer())
      .get('/audit')
      .set(auth(tokenSuperAdmin))
      .expect(200);

    const entityIds = res.body.data.map((l: { entityId: string }) => l.entityId);
    expect(entityIds).toContain('dev-a');
    expect(entityIds).toContain('dev-b');
    expect(entityIds).toContain('dev-orphan');
  });

  it('log legacy sin tenantId solo visible para SUPERADMIN', async () => {
    const resAdminA = await request(app.getHttpServer())
      .get('/audit?action=device.config.ack')
      .set(auth(tokenAdminA))
      .expect(200);

    expect(resAdminA.body.data).toHaveLength(0);

    const resSuper = await request(app.getHttpServer())
      .get('/audit?action=device.config.ack')
      .set(auth(tokenSuperAdmin))
      .expect(200);

    expect(resSuper.body.data).toHaveLength(1);
    expect(resSuper.body.data[0].entityId).toBe('dev-orphan');
  });
});
