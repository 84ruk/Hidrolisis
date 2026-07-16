import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { EmqxApiService } from '../../src/emqx/emqx-api.service';
import request from 'supertest';
import { Role } from '@prisma/client';
import { createHash } from 'crypto';
import {
  createE2eApp,
  createUserInDb,
  createTenantInDb,
  loginUser,
  truncateUsers,
  truncateTenants,
} from './test-utils';
import {
  signClaimV1,
} from '../../src/provision/claim-token.utils';

const TEST_MAC = 'AA:BB:CC:DD:EE:FF';
const CLAIM_SECRET = 'e2e-claim-secret-minimum-32-characters-long';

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

describe('Provisioning F3 — smoke e2e', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let tenantId: string;
  let mockEmqx: { syncDeviceUser: jest.Mock };

  beforeAll(async () => {
    process.env.CLAIM_SECRET = '';
    process.env.CLAIM_STRICT = 'false';

    mockEmqx = {
      syncDeviceUser: jest.fn().mockResolvedValue(undefined),
    };

    const { AppModule } = await import('../../src/app.module');
    const { Test } = await import('@nestjs/testing');
    const { ValidationPipe } = await import('@nestjs/common');
    const { MqttService } = await import('../../src/mqtt/mqtt.service');
    const cookieParser = (await import('cookie-parser')).default;

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MqttService)
      .useValue({
        publish: jest.fn(),
        onModuleInit: jest.fn(),
        onModuleDestroy: jest.fn(),
      })
      .overrideProvider(EmqxApiService)
      .useValue(mockEmqx)
      .compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    delete process.env.CLAIM_SECRET;
    delete process.env.CLAIM_STRICT;
    await app.close();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    mockEmqx.syncDeviceUser.mockResolvedValue(undefined);
    process.env.CLAIM_SECRET = '';
    process.env.CLAIM_STRICT = 'false';

    await prisma.auditLog.deleteMany({});
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantId = await createTenantInDb(prisma, { name: 'Prov F3', slug: 'prov-f3' });
    await createUserInDb(prisma, {
      email: 'admin-f3@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId,
    });
    adminToken = (await loginUser(app.getHttpServer(), 'admin-f3@test.com', 'Admin123!')).accessToken;
  });

  it('flujo legacy: register → generate → POST /provision → credenciales MQTT', async () => {
    await seedDevice(prisma, 'prov-f3-001', { tenantId, isAllowed: true });

    const genRes = await request(app.getHttpServer())
      .post('/devices/prov-f3-001/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(genRes.body.code).toMatch(/^[A-Z0-9]{8}$/);

    const provRes = await request(app.getHttpServer())
      .post('/provision')
      .send({
        claimToken: genRes.body.code,
        macAddress: TEST_MAC,
      })
      .expect(200);

    expect(provRes.body).toMatchObject({
      deviceId: 'prov-f3-001',
      mqttUsername: 'prov-f3-001',
      mqttHost: expect.any(String),
      mqttPort: expect.any(Number),
    });
    expect(provRes.body.mqttPassword).toBeDefined();

    const device = await prisma.device.findUnique({ where: { deviceId: 'prov-f3-001' } });
    expect(device?.provisioningCodeHash).toBeNull();
    expect(device?.deviceSecret).toBeTruthy();
    expect(device?.macAddress).toBe(TEST_MAC);

    await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: genRes.body.code, macAddress: TEST_MAC })
      .expect(401);
  });

  it('token inválido → 401 TOKEN_INVALID', async () => {
    await seedDevice(prisma, 'prov-f3-002', { tenantId, isAllowed: true });

    const res = await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: 'ZZZZZZZZ', macAddress: TEST_MAC })
      .expect(401);

    expect(res.body.code).toBe('TOKEN_INVALID');
  });

  it('broker failure: claim consumido; mismo token no reutilizable; nuevo generate sí', async () => {
    await seedDevice(prisma, 'prov-f3-broker', { tenantId, isAllowed: true });

    const genRes = await request(app.getHttpServer())
      .post('/devices/prov-f3-broker/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    mockEmqx.syncDeviceUser.mockRejectedValueOnce(new Error('broker down'));

    const failRes = await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: genRes.body.code, macAddress: TEST_MAC })
      .expect(503);

    expect(failRes.body.code).toBe('BACKEND_UNAVAILABLE');

    // F3A: consume atómico ocurre antes de rotate → claim no reutilizable.
    const afterFail = await prisma.device.findUnique({
      where: { deviceId: 'prov-f3-broker' },
    });
    expect(afterFail?.provisioningCodeHash).toBeNull();

    mockEmqx.syncDeviceUser.mockResolvedValue(undefined);

    const retrySame = await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: genRes.body.code, macAddress: TEST_MAC })
      .expect(401);
    expect(retrySame.body.code).toBe('TOKEN_INVALID');

    const gen2 = await request(app.getHttpServer())
      .post('/devices/prov-f3-broker/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: gen2.body.code, macAddress: TEST_MAC })
      .expect(200);
  });
});

describe('Provisioning F3 — HMAC e2e', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let tenantId: string;

  beforeAll(async () => {
    process.env.CLAIM_SECRET = CLAIM_SECRET;
    process.env.CLAIM_STRICT = 'true';

    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    delete process.env.CLAIM_SECRET;
    delete process.env.CLAIM_STRICT;
    await app.close();
  });

  beforeEach(async () => {
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantId = await createTenantInDb(prisma, { name: 'HMAC Tenant', slug: 'hmac-tenant' });
    await createUserInDb(prisma, {
      email: 'admin-hmac@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId,
    });
    adminToken = (await loginUser(app.getHttpServer(), 'admin-hmac@test.com', 'Admin123!')).accessToken;
  });

  it('modo strict: generate devuelve token firmado y provision OK', async () => {
    await seedDevice(prisma, 'prov-hmac-001', { tenantId, isAllowed: true });

    const genRes = await request(app.getHttpServer())
      .post('/devices/prov-hmac-001/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ boundMac: TEST_MAC })
      .expect(200);

    expect(genRes.body.code).toMatch(/^v1\.[A-Z0-9]{8}\.[A-Za-z0-9_-]{22}$/);

    const provRes = await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: genRes.body.code, macAddress: TEST_MAC })
      .expect(200);

    expect(provRes.body.deviceId).toBe('prov-hmac-001');
  });

  it('modo strict: firma inválida → 401 genérico', async () => {
    const raw = 'ABCD1234';
    const codeHash = createHash('sha256').update(raw).digest('hex');
    const expiresAt = new Date(Date.now() + 15 * 60_000);
    const expiresAtUnix = Math.floor(expiresAt.getTime() / 1000);

    await prisma.device.create({
      data: {
        deviceId: 'prov-hmac-bad',
        isAllowed: true,
        firstSeenAt: new Date(),
        tenantId,
        provisioningCodeHash: codeHash,
        provisioningCodeExpiresAt: expiresAt,
        provisioningBoundMac: TEST_MAC,
      },
    });

    const good = signClaimV1(raw, CLAIM_SECRET, 'prov-hmac-bad', TEST_MAC, expiresAtUnix);
    const parts = good.split('.');
    // Mutate first Base64URL char (fully used bits). Last-char A↔B can be a no-op
    // for 16-byte payloads (4 unused padding bits) and falsely accept the claim.
    const sig = parts[2];
    const badSig = `${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`;
    const badWire = `${parts[0]}.${parts[1]}.${badSig}`;

    const res = await request(app.getHttpServer())
      .post('/provision')
      .send({
        claimToken: badWire,
        macAddress: TEST_MAC,
      })
      .expect(401);

    expect(res.body.code).toBe('TOKEN_INVALID');
    expect(res.body.message).toBe('Claim token inválido');

    const device = await prisma.device.findUnique({ where: { deviceId: 'prov-hmac-bad' } });
    expect(device?.provisioningCodeHash).toBe(codeHash);
  });

  it('modo strict: case-flip firma → 401', async () => {
    await seedDevice(prisma, 'prov-hmac-case', { tenantId, isAllowed: true });
    const genRes = await request(app.getHttpServer())
      .post('/devices/prov-hmac-case/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ boundMac: TEST_MAC })
      .expect(200);

    const wire = genRes.body.code as string;
    const last = wire.slice(-1);
    const flipped =
      wire.slice(0, -1) +
      (last === last.toUpperCase() ? last.toLowerCase() : last.toUpperCase());
    // If last char is digit, flip an earlier letter in signature
    const mutated =
      flipped === wire
        ? wire.replace(/([A-Za-z])/, (c) =>
            c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase(),
          )
        : flipped;

    await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: mutated, macAddress: TEST_MAC })
      .expect(401);
  });

  it('modo strict: legacy sin firma → 401', async () => {
    const raw = 'WXYZ9876';
    const codeHash = createHash('sha256').update(raw).digest('hex');

    await prisma.device.create({
      data: {
        deviceId: 'prov-hmac-legacy',
        isAllowed: true,
        firstSeenAt: new Date(),
        tenantId,
        provisioningCodeHash: codeHash,
        provisioningCodeExpiresAt: new Date(Date.now() + 15 * 60_000),
        provisioningBoundMac: TEST_MAC,
      },
    });

    const res = await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: raw, macAddress: TEST_MAC })
      .expect(401);

    expect(res.body.code).toBe('TOKEN_INVALID');
  });
});

describe('Provisioning F3 — HMAC compatible (strict off)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let tenantId: string;

  beforeAll(async () => {
    process.env.CLAIM_SECRET = CLAIM_SECRET;
    process.env.CLAIM_STRICT = 'false';

    const { AppModule } = await import('../../src/app.module');
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    delete process.env.CLAIM_SECRET;
    delete process.env.CLAIM_STRICT;
    await app.close();
  });

  beforeEach(async () => {
    await prisma.device.deleteMany({});
    await truncateUsers(prisma);
    await truncateTenants(prisma);

    tenantId = await createTenantInDb(prisma, { name: 'Compat', slug: 'compat-tenant' });
    await createUserInDb(prisma, {
      email: 'admin-compat@test.com',
      password: 'Admin123!',
      role: Role.ADMIN,
      tenantId,
    });
    adminToken = (await loginUser(app.getHttpServer(), 'admin-compat@test.com', 'Admin123!')).accessToken;
  });

  it('acepta token legacy de 8 chars con CLAIM_SECRET y strict off', async () => {
    const raw = 'LEGACY01';
    const codeHash = createHash('sha256').update(raw).digest('hex');

    await prisma.device.create({
      data: {
        deviceId: 'prov-compat-legacy',
        isAllowed: true,
        firstSeenAt: new Date(),
        tenantId,
        provisioningCodeHash: codeHash,
        provisioningCodeExpiresAt: new Date(Date.now() + 15 * 60_000),
      },
    });

    await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: raw, macAddress: TEST_MAC })
      .expect(200);
  });

  it('acepta token firmado generado por admin con strict off', async () => {
    await seedDevice(prisma, 'prov-compat-signed', { tenantId, isAllowed: true });

    const genRes = await request(app.getHttpServer())
      .post('/devices/prov-compat-signed/provision/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(genRes.body.code).toMatch(/^v1\./);

    await request(app.getHttpServer())
      .post('/provision')
      .send({ claimToken: genRes.body.code, macAddress: TEST_MAC })
      .expect(200);
  });
});
