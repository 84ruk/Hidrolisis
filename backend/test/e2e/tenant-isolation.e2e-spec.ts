import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import request from 'supertest';
import { Role } from '@prisma/client';
import {
  createE2eApp,
  createUserInDb,
  createTenantInDb,
  loginUser,
  truncateUsers,
  truncateTenants,
} from './test-utils';

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

async function seedDevice(
  prisma: PrismaService,
  deviceId: string,
  opts: { tenantId?: string; isAllowed?: boolean } = {},
): Promise<void> {
  await prisma.device.create({
    data: {
      deviceId,
      isAllowed: opts.isAllowed ?? true,
      firstSeenAt: new Date(),
      tenantId: opts.tenantId ?? null,
    },
  });
}

async function seedRecipe(
  prisma: PrismaService,
  name: string,
  tenantId: string | null,
): Promise<string> {
  const recipe = await prisma.reactorRecipe.create({
    data: {
      name,
      targetTempC: 55,
      pHMin: 4.5,
      pHMax: 5.5,
      reactionDurationMin: 120,
      inactivationTempC: 80,
      inactivationDurationMin: 15,
      tenantId,
    },
    select: { id: true },
  });
  return recipe.id;
}

// ─────────────────────────────────────────────────────────────────────────────
// Suite 1: TenantGuard
// ─────────────────────────────────────────────────────────────────────────────

describe('TenantGuard (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);
  });

  it('usuario sin tenantId recibe 403 en GET /devices', async () => {
    await createUserInDb(prisma, {
      email: 'orphan@test.com',
      password: 'Test123!',
      role: Role.ADMIN,
      // sin tenantId
    });
    const { accessToken } = await loginUser(app.getHttpServer(), 'orphan@test.com', 'Test123!');

    await request(app.getHttpServer())
      .get('/devices')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(403);
  });

  it('SUPERADMIN sin tenantId puede acceder a GET /devices', async () => {
    await createUserInDb(prisma, {
      email: 'superadmin@test.com',
      password: 'Super123!',
      role: Role.SUPERADMIN,
      // sin tenantId — SUPERADMIN no necesita tenant
    });
    const { accessToken } = await loginUser(
      app.getHttpServer(),
      'superadmin@test.com',
      'Super123!',
    );

    await request(app.getHttpServer())
      .get('/devices')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 2: Aislamiento de devices entre tenants
// ─────────────────────────────────────────────────────────────────────────────

describe('Device isolation between tenants (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let tokenA: string;
  let tokenB: string;
  let superAdminToken: string;
  let tenantAId: string;
  let tenantBId: string;

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantAId = await createTenantInDb(prisma, { name: 'Tenant A', slug: 'tenant-a' });
    tenantBId = await createTenantInDb(prisma, { name: 'Tenant B', slug: 'tenant-b' });

    await createUserInDb(prisma, {
      email: 'admin-a@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: tenantAId,
    });
    await createUserInDb(prisma, {
      email: 'admin-b@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: tenantBId,
    });
    await createUserInDb(prisma, {
      email: 'superadmin@test.com',
      password: 'Super123!',
      role: Role.SUPERADMIN,
    });

    tokenA = (await loginUser(app.getHttpServer(), 'admin-a@test.com', 'Admin123!')).accessToken;
    tokenB = (await loginUser(app.getHttpServer(), 'admin-b@test.com', 'Admin123!')).accessToken;
    superAdminToken = (
      await loginUser(app.getHttpServer(), 'superadmin@test.com', 'Super123!')
    ).accessToken;

    await seedDevice(prisma, 'device-a-001', { tenantId: tenantAId });
    await seedDevice(prisma, 'device-b-001', { tenantId: tenantBId });
  });

  it('ADMIN del tenant A solo ve devices de su tenant', async () => {
    const res = await request(app.getHttpServer())
      .get('/devices')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    const deviceIds: string[] = res.body.map((d: any) => d.deviceId);
    expect(deviceIds).toContain('device-a-001');
    expect(deviceIds).not.toContain('device-b-001');
  });

  it('ADMIN del tenant A recibe 403 al intentar ver device del tenant B', async () => {
    await request(app.getHttpServer())
      .get('/devices/device-b-001')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(403);
  });

  it('ADMIN del tenant B no puede ver device del tenant A', async () => {
    await request(app.getHttpServer())
      .get('/devices/device-a-001')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(403);
  });

  it('SUPERADMIN ve devices de todos los tenants', async () => {
    const res = await request(app.getHttpServer())
      .get('/devices')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .expect(200);

    const deviceIds: string[] = res.body.map((d: any) => d.deviceId);
    expect(deviceIds).toContain('device-a-001');
    expect(deviceIds).toContain('device-b-001');
  });

  it('SUPERADMIN puede acceder al device de cualquier tenant', async () => {
    const res = await request(app.getHttpServer())
      .get('/devices/device-b-001')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .expect(200);

    expect(res.body.deviceId).toBe('device-b-001');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 3: Aislamiento de recetas de reactor entre tenants
// ─────────────────────────────────────────────────────────────────────────────

describe('Reactor recipe isolation between tenants (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let tokenA: string;
  let tokenB: string;
  let superAdminToken: string;
  let tenantAId: string;
  let tenantBId: string;

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.reactorLot.deleteMany({});
    await prisma.reactorRecipe.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantAId = await createTenantInDb(prisma, { name: 'Tenant A', slug: 'tenant-a' });
    tenantBId = await createTenantInDb(prisma, { name: 'Tenant B', slug: 'tenant-b' });

    await createUserInDb(prisma, {
      email: 'admin-a@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: tenantAId,
    });
    await createUserInDb(prisma, {
      email: 'admin-b@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId: tenantBId,
    });
    await createUserInDb(prisma, {
      email: 'superadmin@test.com',
      password: 'Super123!',
      role: Role.SUPERADMIN,
    });

    tokenA = (await loginUser(app.getHttpServer(), 'admin-a@test.com', 'Admin123!')).accessToken;
    tokenB = (await loginUser(app.getHttpServer(), 'admin-b@test.com', 'Admin123!')).accessToken;
    superAdminToken = (
      await loginUser(app.getHttpServer(), 'superadmin@test.com', 'Super123!')
    ).accessToken;
  });

  it('ADMIN tenant A solo ve recetas de su tenant', async () => {
    await seedRecipe(prisma, 'Recipe A', tenantAId);
    await seedRecipe(prisma, 'Recipe B', tenantBId);

    const res = await request(app.getHttpServer())
      .get('/reactor/recipes')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    const names: string[] = res.body.map((r: any) => r.name);
    expect(names).toContain('Recipe A');
    expect(names).not.toContain('Recipe B');
  });

  it('ADMIN tenant A recibe 403 al intentar ver receta del tenant B', async () => {
    const recipeBId = await seedRecipe(prisma, 'Recipe B', tenantBId);

    await request(app.getHttpServer())
      .get(`/reactor/recipes/${recipeBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(403);
  });

  it('SUPERADMIN ve recetas de todos los tenants', async () => {
    await seedRecipe(prisma, 'Recipe A', tenantAId);
    await seedRecipe(prisma, 'Recipe B', tenantBId);

    const res = await request(app.getHttpServer())
      .get('/reactor/recipes')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .expect(200);

    const names: string[] = res.body.map((r: any) => r.name);
    expect(names).toContain('Recipe A');
    expect(names).toContain('Recipe B');
  });

  it('receta creada por ADMIN queda asignada a su tenant', async () => {
    const res = await request(app.getHttpServer())
      .post('/reactor/recipes')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Enzima Test',
        targetTempC: 55,
        pHMin: 4.5,
        pHMax: 5.5,
        reactionDurationMin: 120,
        inactivationTempC: 80,
        inactivationDurationMin: 15,
      })
      .expect(201);

    const stored = await prisma.reactorRecipe.findUnique({
      where: { id: res.body.id },
      select: { tenantId: true },
    });
    expect(stored?.tenantId).toBe(tenantAId);
  });

  it('receta del tenant A no aparece en lista del tenant B', async () => {
    await seedRecipe(prisma, 'Recipe A', tenantAId);

    const res = await request(app.getHttpServer())
      .get('/reactor/recipes')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);

    const names: string[] = res.body.map((r: any) => r.name);
    expect(names).not.toContain('Recipe A');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 4: CRUD de tenants (solo SUPERADMIN)
// ─────────────────────────────────────────────────────────────────────────────

describe('Tenant management CRUD (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let superAdminToken: string;
  let adminToken: string;

  beforeAll(async () => {
    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    const tenantId = await createTenantInDb(prisma, {
      name: 'Admin Tenant',
      slug: 'admin-tenant',
    });
    await createUserInDb(prisma, {
      email: 'admin@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId,
    });
    await createUserInDb(prisma, {
      email: 'superadmin@test.com',
      password: 'Super123!',
      role: Role.SUPERADMIN,
    });

    adminToken = (await loginUser(app.getHttpServer(), 'admin@test.com', 'Admin123!')).accessToken;
    superAdminToken = (
      await loginUser(app.getHttpServer(), 'superadmin@test.com', 'Super123!')
    ).accessToken;
  });

  it('ADMIN recibe 403 al intentar GET /tenants', async () => {
    await request(app.getHttpServer())
      .get('/tenants')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(403);
  });

  it('SUPERADMIN puede crear un tenant', async () => {
    const res = await request(app.getHttpServer())
      .post('/tenants')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'New Tenant', slug: 'new-tenant' })
      .expect(201);

    expect(res.body.name).toBe('New Tenant');
    expect(res.body.slug).toBe('new-tenant');
    expect(res.body.status).toBe('ACTIVE');
  });

  it('rechaza crear tenant con slug duplicado', async () => {
    await request(app.getHttpServer())
      .post('/tenants')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Duplicate', slug: 'admin-tenant' })
      .expect(409);
  });

  it('SUPERADMIN puede listar tenants', async () => {
    const res = await request(app.getHttpServer())
      .get('/tenants')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThanOrEqual(1);
  });

  it('SUPERADMIN puede actualizar el status de un tenant', async () => {
    const newTenant = await request(app.getHttpServer())
      .post('/tenants')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Suspendable', slug: 'suspendable' })
      .expect(201);

    const res = await request(app.getHttpServer())
      .patch(`/tenants/${newTenant.body.id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ status: 'SUSPENDED' })
      .expect(200);

    expect(res.body.status).toBe('SUSPENDED');
  });

  it('SUPERADMIN puede asignar usuario a tenant', async () => {
    // Crear usuario sin tenant
    const user = await createUserInDb(prisma, {
      email: 'unassigned@test.com',
      password: 'Test123!',
      role: Role.OPERATOR,
    });

    const newTenant = await request(app.getHttpServer())
      .post('/tenants')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Target Tenant', slug: 'target-tenant' })
      .expect(201);

    const res = await request(app.getHttpServer())
      .post(`/tenants/${newTenant.body.id}/users/${user.id}`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .expect(200);

    expect(res.body.tenantId).toBe(newTenant.body.id);
  });

  it('SUPERADMIN puede asignar device a tenant', async () => {
    await prisma.device.create({
      data: { deviceId: 'device-unassigned', isAllowed: true, firstSeenAt: new Date() },
    });

    const newTenant = await request(app.getHttpServer())
      .post('/tenants')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({ name: 'Device Tenant', slug: 'device-tenant' })
      .expect(201);

    const res = await request(app.getHttpServer())
      .post(`/tenants/${newTenant.body.id}/devices/device-unassigned`)
      .set('Authorization', `Bearer ${superAdminToken}`)
      .expect(200);

    expect(res.body.tenantId).toBe(newTenant.body.id);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Suite 5: Flujo de provisioning e2e
// ─────────────────────────────────────────────────────────────────────────────

describe('Provisioning flow (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let tenantId: string;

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
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantId = await createTenantInDb(prisma, { name: 'Prov Tenant', slug: 'prov-tenant' });
    await createUserInDb(prisma, {
      email: 'admin@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId,
    });
    adminToken = (await loginUser(app.getHttpServer(), 'admin@test.com', 'Admin123!')).accessToken;
  });

  it('flujo completo: generate → provision sin deviceId → recibe identidad en respuesta', async () => {
    // El dispositivo NO envía su deviceId — lo recibe del backend en la respuesta.
    // 1. Crear dispositivo aprobado
    await seedDevice(prisma, 'prov-device-001', { tenantId, isAllowed: true });

    // 2. Admin genera código de provisioning
    const genRes = await request(app.getHttpServer())
      .post('/devices/prov-device-001/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(genRes.body.code).toMatch(/^[A-Z0-9]{8}$/);
    expect(genRes.body.deviceId).toBe('prov-device-001');
    expect(genRes.body.expiresAt).toBeDefined();

    // 3. Dispositivo reclama con claimToken + macAddress (contrato congelado)
    const provRes = await request(app.getHttpServer())
      .post('/provision')
      .send({
        claimToken: genRes.body.code,
        macAddress: 'AA:BB:CC:DD:EE:FF',
      })
      .expect(200);

    expect(provRes.body.deviceId).toBe('prov-device-001');
    expect(provRes.body.mqttUsername).toBe('prov-device-001');
    expect(provRes.body.mqttPassword).toBeDefined();
    expect(provRes.body.mqttHost).toBeDefined();
    expect(provRes.body.mqttPort).toBeDefined();

    // 4. Verificar que el código fue consumido (solo se puede usar una vez)
    await request(app.getHttpServer())
      .post('/provision')
      .send({
        claimToken: genRes.body.code,
        macAddress: 'AA:BB:CC:DD:EE:FF',
      })
      .expect(401);
  });

  it('código incorrecto → 401', async () => {
    await seedDevice(prisma, 'prov-device-002', { tenantId, isAllowed: true });

    await request(app.getHttpServer())
      .post('/devices/prov-device-002/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: 'AAAAAAAA', macAddress: 'AA:BB:CC:DD:EE:FF' })
      .expect(401);
  });

  it('código expirado → 401', async () => {
    await seedDevice(prisma, 'prov-device-003', { tenantId, isAllowed: true });
    const { createHash } = await import('crypto');

    const plainCode = 'TESTCODE';
    const codeHash = createHash('sha256').update(plainCode).digest('hex');
    const pastDate = new Date(Date.now() - 60_000); // expirado hace 1 minuto

    await prisma.device.update({
      where: { deviceId: 'prov-device-003' },
      data: {
        provisioningCodeHash: codeHash,
        provisioningCodeExpiresAt: pastDate,
      },
    });

    await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: plainCode, macAddress: 'AA:BB:CC:DD:EE:FF' })
      .expect(401);
  });

  it('MAC binding correcto → 200', async () => {
    await seedDevice(prisma, 'prov-device-004', { tenantId, isAllowed: true });

    const genRes = await request(app.getHttpServer())
      .post('/devices/prov-device-004/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ boundMac: 'AA:BB:CC:DD:EE:FF' })
      .expect(200);

    expect(genRes.body.boundMac).toBe('AA:BB:CC:DD:EE:FF');

    // Sin deviceId en el body — el backend identifica por código + MAC
    const provRes = await request(app.getHttpServer())
      .post('/provision')
      .send({
        claimToken: genRes.body.code,
        macAddress: 'AA:BB:CC:DD:EE:FF',
      })
      .expect(200);

    expect(provRes.body.deviceId).toBe('prov-device-004');
    expect(provRes.body.mqttUsername).toBe('prov-device-004');
  });

  it('MAC binding incorrecto → 401', async () => {
    await seedDevice(prisma, 'prov-device-005', { tenantId, isAllowed: true });

    const genRes = await request(app.getHttpServer())
      .post('/devices/prov-device-005/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ boundMac: 'AA:BB:CC:DD:EE:FF' })
      .expect(200);

    // MAC diferente → rechazo
    await request(app.getHttpServer())
      .post('/provision')
      .send({
        claimToken: genRes.body.code,
        macAddress: '11:22:33:44:55:66',
      })
      .expect(401);
  });

  it('dispositivo no aprobado no puede generar código', async () => {
    await seedDevice(prisma, 'prov-device-006', { tenantId, isAllowed: false });

    await request(app.getHttpServer())
      .post('/devices/prov-device-006/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
  });
});
