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

// MqttService mockeado: no intenta conectarse al broker en tests
const mockMqttService = {
  publish: jest.fn(),
  onModuleInit: jest.fn(),
  onModuleDestroy: jest.fn(),
};

async function createReactorApp(): Promise<INestApplication> {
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

const recipeDto = {
  name: 'Enzima Test',
  targetTempC: 55,
  pHMin: 4.5,
  pHMax: 5.5,
  reactionDurationMin: 120,
  inactivationTempC: 80,
  inactivationDurationMin: 15,
};

describe('Reactor (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let operatorToken: string;

  beforeAll(async () => {
    app = await createReactorApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.reactorAlarm.deleteMany({});
    await prisma.telemetryReading.deleteMany({});
    await prisma.reactorLot.deleteMany({});
    await prisma.reactorRecipe.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    const tenantId = await createTenantInDb(prisma, { name: 'Reactor Test', slug: 'reactor-test' });
    await createUserInDb(prisma, { email: 'admin@test.com', password: 'Admin123!', role: Role.ADMIN, tenantId });
    await createUserInDb(prisma, { email: 'operator@test.com', password: 'Operator123!', role: Role.OPERATOR, tenantId });
    const auth = await loginUser(app.getHttpServer(), 'admin@test.com', 'Admin123!');
    token = auth.accessToken;
    operatorToken = (await loginUser(app.getHttpServer(), 'operator@test.com', 'Operator123!')).accessToken;
  });

  // ── Auth guard ────────────────────────────────────────────

  it('GET /reactor/recipes sin token → 401', async () => {
    await request(app.getHttpServer()).get('/reactor/recipes').expect(401);
  });

  it('GET /reactor/lots sin token → 401', async () => {
    await request(app.getHttpServer()).get('/reactor/lots').expect(401);
  });

  // ── Recipes CRUD ──────────────────────────────────────────

  it('POST /reactor/recipes → 201 con version=1 y isLatest=true', async () => {
    const res = await request(app.getHttpServer())
      .post('/reactor/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(recipeDto)
      .expect(201);

    expect(res.body).toMatchObject({ name: 'Enzima Test', version: 1, isLatest: true, baseId: null });
  });

  it('GET /reactor/recipes solo devuelve versiones isLatest', async () => {
    // Crear receta y un lote para forzar nueva versión
    const { body: r1 } = await request(app.getHttpServer())
      .post('/reactor/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(recipeDto)
      .expect(201);

    await request(app.getHttpServer())
      .post('/reactor/lots')
      .set('Authorization', `Bearer ${token}`)
      .send({ recipeId: r1.id })
      .expect(201);

    await request(app.getHttpServer())
      .patch(`/reactor/recipes/${r1.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ targetTempC: 60 })
      .expect(200);

    const { body: list } = await request(app.getHttpServer())
      .get('/reactor/recipes')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    // Solo debe aparecer la última versión
    expect(list).toHaveLength(1);
    expect(list[0].isLatest).toBe(true);
    expect(list[0].version).toBe(2);
  });

  // ── Recipe versioning ─────────────────────────────────────

  it('PATCH /reactor/recipes/:id sin lotes → edición in-place (mismo id)', async () => {
    const { body: recipe } = await request(app.getHttpServer())
      .post('/reactor/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(recipeDto)
      .expect(201);

    const { body: updated } = await request(app.getHttpServer())
      .patch(`/reactor/recipes/${recipe.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ targetTempC: 58 })
      .expect(200);

    expect(updated.id).toBe(recipe.id);
    expect(updated.targetTempC).toBe(58);
    expect(updated.version).toBe(1);
  });

  it('PATCH /reactor/recipes/:id con lotes → nueva versión (id distinto)', async () => {
    const { body: recipe } = await request(app.getHttpServer())
      .post('/reactor/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(recipeDto)
      .expect(201);

    await request(app.getHttpServer())
      .post('/reactor/lots')
      .set('Authorization', `Bearer ${token}`)
      .send({ recipeId: recipe.id })
      .expect(201);

    const { body: v2 } = await request(app.getHttpServer())
      .patch(`/reactor/recipes/${recipe.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ targetTempC: 60 })
      .expect(200);

    expect(v2.id).not.toBe(recipe.id);
    expect(v2.version).toBe(2);
    expect(v2.isLatest).toBe(true);
    expect(v2.baseId).toBe(recipe.id);
  });

  it('PATCH sobre versión no-latest → 400', async () => {
    const { body: r1 } = await request(app.getHttpServer())
      .post('/reactor/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(recipeDto)
      .expect(201);

    await request(app.getHttpServer())
      .post('/reactor/lots')
      .set('Authorization', `Bearer ${token}`)
      .send({ recipeId: r1.id })
      .expect(201);

    // Crear v2
    await request(app.getHttpServer())
      .patch(`/reactor/recipes/${r1.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ targetTempC: 60 })
      .expect(200);

    // Intentar editar v1 (ya no es latest)
    await request(app.getHttpServer())
      .patch(`/reactor/recipes/${r1.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ targetTempC: 99 })
      .expect(400);
  });

  it('GET /reactor/recipes/:id/history devuelve todas las versiones ordenadas', async () => {
    const { body: r1 } = await request(app.getHttpServer())
      .post('/reactor/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(recipeDto)
      .expect(201);

    await request(app.getHttpServer())
      .post('/reactor/lots')
      .set('Authorization', `Bearer ${token}`)
      .send({ recipeId: r1.id })
      .expect(201);

    const { body: r2 } = await request(app.getHttpServer())
      .patch(`/reactor/recipes/${r1.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ targetTempC: 60 })
      .expect(200);

    // Historia consultable desde cualquier versión
    for (const id of [r1.id, r2.id]) {
      const { body: history } = await request(app.getHttpServer())
        .get(`/reactor/recipes/${id}/history`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(history).toHaveLength(2);
      expect(history[0].version).toBe(1);
      expect(history[1].version).toBe(2);
    }
  });

  // ── Lots ──────────────────────────────────────────────────

  it('POST /reactor/lots con receta no-latest → 400', async () => {
    const { body: r1 } = await request(app.getHttpServer())
      .post('/reactor/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(recipeDto)
      .expect(201);

    await request(app.getHttpServer())
      .post('/reactor/lots')
      .set('Authorization', `Bearer ${token}`)
      .send({ recipeId: r1.id })
      .expect(201);

    await request(app.getHttpServer())
      .patch(`/reactor/recipes/${r1.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ targetTempC: 60 })
      .expect(200);

    // r1 ya no es latest
    await request(app.getHttpServer())
      .post('/reactor/lots')
      .set('Authorization', `Bearer ${token}`)
      .send({ recipeId: r1.id })
      .expect(400);
  });

  it('GET /reactor/lots devuelve lista con receta incluida', async () => {
    const { body: recipe } = await request(app.getHttpServer())
      .post('/reactor/recipes')
      .set('Authorization', `Bearer ${token}`)
      .send(recipeDto)
      .expect(201);

    await request(app.getHttpServer())
      .post('/reactor/lots')
      .set('Authorization', `Bearer ${token}`)
      .send({ recipeId: recipe.id })
      .expect(201);

    const { body: lots } = await request(app.getHttpServer())
      .get('/reactor/lots')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(lots.data).toHaveLength(1);
    expect(lots.data[0]).toHaveProperty('recipe');
    expect(lots.data[0].recipe.id).toBe(recipe.id);
  });

  // ── Telemetry ─────────────────────────────────────────────

  it('GET /reactor/telemetry devuelve lista vacía inicialmente', async () => {
    const { body } = await request(app.getHttpServer())
      .get('/reactor/telemetry')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(0);
  });

  // ── Alarms ────────────────────────────────────────────────

  it('GET /reactor/alarms devuelve lista vacía inicialmente', async () => {
    const { body } = await request(app.getHttpServer())
      .get('/reactor/alarms')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(Array.isArray(body)).toBe(true);
  });

  it('PATCH /reactor/alarms/:id/resolve → 200 y resolvedAt seteado', async () => {
    const alarm = await prisma.reactorAlarm.create({
      data: { deviceId: 'reactor-001', message: 'Test alarm', type: 'GENERIC', severity: 'WARNING' },
    });

    const { body } = await request(app.getHttpServer())
      .patch(`/reactor/alarms/${alarm.id}/resolve`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(body.resolvedAt).toBeDefined();
    expect(body.id).toBe(alarm.id);
  });

  it('PATCH /reactor/alarms/:id/resolve con ID inexistente → 404', async () => {
    await request(app.getHttpServer())
      .patch('/reactor/alarms/non-existent-id/resolve')
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
  });

  it('PATCH /reactor/alarms/:id/resolve sobre alarma ya resuelta → 400', async () => {
    const alarm = await prisma.reactorAlarm.create({
      data: {
        deviceId: 'reactor-001',
        message: 'Already resolved',
        type: 'GENERIC',
        severity: 'WARNING',
        resolvedAt: new Date(),
      },
    });

    await request(app.getHttpServer())
      .patch(`/reactor/alarms/${alarm.id}/resolve`)
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
  });

  // ── Command ───────────────────────────────────────────────

  it('POST /reactor/command publica en MQTT y devuelve sent:true', async () => {
    const { body } = await request(app.getHttpServer())
      .post('/reactor/command')
      .set('Authorization', `Bearer ${token}`)
      .send({ deviceId: 'reactor-001', command: 'start' })
      .expect(201);

    expect(body.sent).toBe(true);
    expect(mockMqttService.publish).toHaveBeenCalledWith(
      'reactor/reactor-001/command',
      expect.stringContaining('"command":"start"'),
    );
  });

  it('POST /reactor/command con OPERATOR → 201', async () => {
    const { body } = await request(app.getHttpServer())
      .post('/reactor/command')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ deviceId: 'reactor-001', command: 'start' })
      .expect(201);

    expect(body.sent).toBe(true);
  });
});
