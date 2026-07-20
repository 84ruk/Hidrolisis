/**
 * T051 — E2E: dos start concurrentes → un solo RUNNING (índice parcial).
 * Requiere DB de test migrada (`npm run test:db:up && npm run test:db:migrate`).
 */
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConflictException } from '@nestjs/common';
import { OtaRolloutStatus } from '@prisma/client';
import cookieParser from 'cookie-parser';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import { OtaRolloutService } from '../../src/ota/ota-rollout.service';

const mockMqtt = {
  publish: jest.fn(),
  onModuleInit: jest.fn(),
  onModuleDestroy: jest.fn(),
};

describe('T051 concurrent start (partial unique RUNNING/tenant)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let rollouts: OtaRolloutService;
  const tenantSlug = `t051-concurrent-${Date.now()}`;
  let tenantId: string;
  let firmwareId: string;
  let r1: string;
  let r2: string;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MqttService)
      .useValue(mockMqtt)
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
    rollouts = app.get(OtaRolloutService);

    const tenant = await prisma.tenant.create({
      data: { name: 'T051 Concurrent', slug: tenantSlug },
    });
    tenantId = tenant.id;

    await prisma.device.create({
      data: {
        deviceId: `dev-${tenantSlug}-a`,
        tenantId,
        isAllowed: true,
        firstSeenAt: new Date(),
      },
    });
    await prisma.device.create({
      data: {
        deviceId: `dev-${tenantSlug}-b`,
        tenantId,
        isAllowed: true,
        firstSeenAt: new Date(),
      },
    });

    const fw = await prisma.firmwareRelease.create({
      data: {
        version: `9.9.${Date.now() % 100000}`,
        versionInt: 999000 + (Date.now() % 1000),
        filePath: '/tmp/t051.bin',
        fileSize: 1,
        sha256: 'a'.repeat(64),
      },
    });
    firmwareId = fw.id;

    const a = await rollouts.create({
      tenantId,
      firmwareId,
      targetDeviceIds: [`dev-${tenantSlug}-a`],
    });
    const b = await rollouts.create({
      tenantId,
      firmwareId,
      targetDeviceIds: [`dev-${tenantSlug}-b`],
    });
    r1 = a.id;
    r2 = b.id;
  }, 60000);

  afterAll(async () => {
    if (prisma && tenantId) {
      await prisma.otaRolloutMembership.deleteMany({
        where: { rollout: { tenantId } },
      });
      await prisma.otaRollout.deleteMany({ where: { tenantId } });
      await prisma.device.deleteMany({ where: { tenantId } });
      await prisma.firmwareRelease.deleteMany({ where: { id: firmwareId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
    }
    await app?.close();
  });

  it('dos start simultáneos → exactamente un RUNNING + un Conflict', async () => {
    mockMqtt.publish.mockClear();
    const results = await Promise.allSettled([
      rollouts.start(r1),
      rollouts.start(r2),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    const err = (rejected[0] as PromiseRejectedResult).reason;
    expect(err).toBeInstanceOf(ConflictException);

    const running = await prisma.otaRollout.count({
      where: { tenantId, status: OtaRolloutStatus.RUNNING },
    });
    expect(running).toBe(1);
    expect(mockMqtt.publish).not.toHaveBeenCalled();
  });
});
