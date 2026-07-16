import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AlertsService } from '../../src/alerts/alerts.service';
import cookieParser from 'cookie-parser';

async function createMqttSecurityApp(): Promise<INestApplication> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(MqttService)
    .useFactory({
      factory: (
        config: ConfigService,
        events: EventEmitter2,
        prisma: PrismaService,
        alerts: AlertsService,
      ) => {
        const service = new MqttService(config, events, prisma, alerts);
        (service as any).client = {
          publish: jest.fn(),
          subscribe: jest.fn(),
          on: jest.fn(),
          end: jest.fn(),
        };
        (service as any).onModuleInit = () => {};
        return service;
      },
      inject: [ConfigService, EventEmitter2, PrismaService, AlertsService],
    })
    .compile();

  const app = moduleFixture.createNestApplication();
  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  await app.init();
  return app;
}

describe('Device security (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let mqtt: MqttService;
  let envBackup: NodeJS.ProcessEnv;

  beforeAll(async () => {
    envBackup = { ...process.env };
    process.env.REQUIRE_DEVICE_SECRET = 'true';
    process.env.REQUIRE_CONFIG_HASH_ACK = 'true';
    app = await createMqttSecurityApp();
    prisma = app.get(PrismaService);
    mqtt = app.get(MqttService);
  });

  afterAll(async () => {
    await app.close();
    process.env = envBackup;
  });

  beforeEach(async () => {
    await prisma.operationalAlert.deleteMany({});
    await prisma.telemetryReading.deleteMany({});
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({});
  });

  it('bloquea telemetría si REQUIRE_DEVICE_SECRET=true y no hay secret', async () => {
    await prisma.device.create({
      data: {
        deviceId: 'reactor-sec-001',
        isAllowed: true,
        firstSeenAt: new Date(),
      },
    });

    await (mqtt as any).handleMessage(
      'reactor/reactor-sec-001/telemetry',
      Buffer.from(JSON.stringify({ tempC: 55, pH: 5.1 })),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    const readings = await prisma.telemetryReading.findMany({
      where: { deviceId: 'reactor-sec-001' },
    });
    expect(readings).toHaveLength(0);

    const alerts = await prisma.operationalAlert.findMany({
      where: { entityId: 'reactor-sec-001', type: 'DEVICE_UNAUTHORIZED' },
    });
    expect(alerts.length).toBeGreaterThan(0);
  });

  it('acepta telemetría si hay secret configurado', async () => {
    await prisma.device.create({
      data: {
        deviceId: 'reactor-sec-002',
        isAllowed: true,
        deviceSecret: 'hashed-secret',
        firstSeenAt: new Date(),
      },
    });

    await (mqtt as any).handleMessage(
      'reactor/reactor-sec-002/telemetry',
      Buffer.from(JSON.stringify({ tempC: 55, pH: 5.1 })),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    const readings = await prisma.telemetryReading.findMany({
      where: { deviceId: 'reactor-sec-002' },
    });
    expect(readings.length).toBeGreaterThan(0);
  });

  it('rechaza ACK sin hash cuando REQUIRE_CONFIG_HASH_ACK=true', async () => {
    await prisma.device.create({
      data: {
        deviceId: 'reactor-ack-001',
        isAllowed: true,
        deviceSecret: 'hashed-secret',
        pendingConfigVersion: 3,
        pendingConfigHash: 'abc',
        pendingConfigPushedAt: new Date(),
        firstSeenAt: new Date(),
      },
    });

    await (mqtt as any).handleMessage(
      'reactor/reactor-ack-001/config/ack',
      Buffer.from(JSON.stringify({ status: 'applied', configVersion: 3 })),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    const device = await prisma.device.findUnique({ where: { deviceId: 'reactor-ack-001' } });
    expect(device?.configVersion).toBeNull();
    expect(device?.pendingConfigVersion).toBe(3);
  });

  it('acepta ACK con hash correcto cuando REQUIRE_CONFIG_HASH_ACK=true', async () => {
    await prisma.device.create({
      data: {
        deviceId: 'reactor-ack-002',
        isAllowed: true,
        deviceSecret: 'hashed-secret',
        pendingConfigVersion: 3,
        pendingConfigHash: 'abc',
        pendingConfigPushedAt: new Date(),
        firstSeenAt: new Date(),
      },
    });

    await (mqtt as any).handleMessage(
      'reactor/reactor-ack-002/config/ack',
      Buffer.from(JSON.stringify({ status: 'applied', configVersion: 3, configHash: 'abc' })),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    const device = await prisma.device.findUnique({ where: { deviceId: 'reactor-ack-002' } });
    expect(device?.configVersion).toBe(3);
    expect(device?.pendingConfigVersion).toBeNull();
  });

  // ── Credential lifecycle inbound (F4) — credentials/saved ─────────────────

  it('emite CREDENTIALS_SAVED cuando el device publica credentials/saved', async () => {
    const events = app.get(EventEmitter2);
    const { MQTT_EVENTS } = await import('../../src/mqtt/mqtt.types');
    const rotationId = 'a1b2c3d4e5f6789012345678abcdef01';

    await prisma.device.create({
      data: {
        deviceId:     'reactor-cred-001',
        isAllowed:    true,
        deviceSecret: 'hashed-secret',
        firstSeenAt:  new Date(),
      },
    });

    let received: unknown = null;
    events.once(MQTT_EVENTS.CREDENTIALS_SAVED, (payload) => {
      received = payload;
    });

    await (mqtt as any).handleMessage(
      'reactor/reactor-cred-001/credentials/saved',
      Buffer.from(JSON.stringify({
        rotationId,
        status:     'saved',
      })),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(received).not.toBeNull();
    expect((received as any).deviceId).toBe('reactor-cred-001');
    expect((received as any).rotationId).toBe(rotationId);
    expect((received as any).status).toBe('saved');
  });

  it('descarta credentials/saved sin rotationId', async () => {
    const events = app.get(EventEmitter2);
    const { MQTT_EVENTS } = await import('../../src/mqtt/mqtt.types');

    await prisma.device.create({
      data: {
        deviceId:     'reactor-cred-002',
        isAllowed:    true,
        deviceSecret: 'hashed-secret',
        firstSeenAt:  new Date(),
      },
    });

    let emitted = false;
    events.once(MQTT_EVENTS.CREDENTIALS_SAVED, () => { emitted = true; });

    await (mqtt as any).handleMessage(
      'reactor/reactor-cred-002/credentials/saved',
      Buffer.from(JSON.stringify({ status: 'saved' })),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(emitted).toBe(false);
  });

  it('no procesa topic legacy credentials/ack (F4-B retirado)', async () => {
    const events = app.get(EventEmitter2);
    const { MQTT_EVENTS } = await import('../../src/mqtt/mqtt.types');

    await prisma.device.create({
      data: {
        deviceId:     'reactor-cred-003',
        isAllowed:    true,
        deviceSecret: 'hashed-secret',
        firstSeenAt:  new Date(),
      },
    });

    let savedEmitted = false;
    events.once(MQTT_EVENTS.CREDENTIALS_SAVED, () => { savedEmitted = true; });

    await (mqtt as any).handleMessage(
      'reactor/reactor-cred-003/credentials/ack',
      Buffer.from(JSON.stringify({
        rotationId: 'xyz',
        status:     'saved',
        timestamp:  new Date().toISOString(),
      })),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(savedEmitted).toBe(false);
    expect(MQTT_EVENTS).not.toHaveProperty('CREDENTIALS_ACK');
  });
});
