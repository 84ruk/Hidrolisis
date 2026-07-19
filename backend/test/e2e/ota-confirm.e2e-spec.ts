import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DeviceStatus, OtaDeployStatus } from '@prisma/client';
import cookieParser from 'cookie-parser';
import { createHash } from 'crypto';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import { OtaConfirmationWatchdog } from '../../src/ota/ota-confirmation-watchdog';
import { MQTT_EVENTS } from '../../src/mqtt/mqtt.types';
import { OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL } from '../../src/ota/ota-remote-confirm.policy';

/**
 * T026 — E2E confirmación remota / timed_out / sin MQTT de movimiento (021).
 * Emite eventos OTA como el broker; MQTT real mockeado.
 */

const mockMqtt = {
  publish: jest.fn(),
  onModuleInit: jest.fn(),
  onModuleDestroy: jest.fn(),
};

const DEVICE_ID = 'reactor-ota-confirm-001';

function isMovementCommandTopic(topic: unknown): boolean {
  if (typeof topic !== 'string') return false;
  return (
    topic.includes('/command') ||
    topic.endsWith('/cmd') ||
    /\/(heater|pump|agitator|motor)\b/i.test(topic)
  );
}

async function createOtaConfirmApp(): Promise<INestApplication> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(MqttService)
    .useValue(mockMqtt)
    .compile();

  const app = moduleFixture.createNestApplication();
  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();
  return app;
}

async function seedFirmwareAndDeployment(
  prisma: PrismaService,
  opts: {
    updateId: string;
    status?: OtaDeployStatus;
    pendingConfirmationAt?: Date | null;
    deviceStatus?: DeviceStatus;
  },
) {
  await prisma.device.upsert({
    where: { deviceId: DEVICE_ID },
    create: {
      deviceId: DEVICE_ID,
      isAllowed: true,
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      status: opts.deviceStatus ?? DeviceStatus.UPDATING,
      otaFailureCount: 0,
    },
    update: {
      status: opts.deviceStatus ?? DeviceStatus.UPDATING,
      otaFailureCount: 0,
      appliedFirmwareVersion: null,
      lastOtaAt: null,
    },
  });

  const version = `9.9.${Date.now() % 100000}`;
  const firmware = await prisma.firmwareRelease.create({
    data: {
      version,
      versionInt: 90900 + (Date.now() % 1000),
      filePath: `${version}.bin`,
      fileSize: 1024,
      sha256: createHash('sha256').update(version).digest('hex'),
      targetBoard: 'esp32-s3',
    },
  });

  const deployment = await prisma.otaDeployment.create({
    data: {
      firmwareId: firmware.id,
      deviceId: DEVICE_ID,
      updateId: opts.updateId,
      downloadTokenHash: createHash('sha256').update(opts.updateId).digest('hex'),
      tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      status: opts.status ?? OtaDeployStatus.PENDING_CONFIRMATION,
      pendingConfirmationAt:
        opts.pendingConfirmationAt === undefined
          ? new Date()
          : opts.pendingConfirmationAt,
    },
  });

  return { firmware, deployment };
}

describe('OTA confirm / timeout (e2e) — T026', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let events: EventEmitter2;
  let watchdog: OtaConfirmationWatchdog;

  beforeAll(async () => {
    app = await createOtaConfirmApp();
    prisma = app.get(PrismaService);
    events = app.get(EventEmitter2);
    watchdog = app.get(OtaConfirmationWatchdog);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await prisma.otaDeployment.deleteMany({});
    await prisma.firmwareRelease.deleteMany({});
    await prisma.deviceConfig.deleteMany({});
    await prisma.device.deleteMany({ where: { deviceId: DEVICE_ID } });
  });

  it('confirmación remota OK → CONFIRMED (no SUCCESS legacy); sin MQTT de movimiento', async () => {
    const updateId = 'upd-confirm-ok';
    await seedFirmwareAndDeployment(prisma, {
      updateId,
      status: OtaDeployStatus.PENDING_CONFIRMATION,
    });

    await events.emitAsync(MQTT_EVENTS.OTA_STATUS, {
      deviceId: DEVICE_ID,
      updateId,
      status: 'success',
      firmwareVersion: '9.9.1',
      detail: 'boot_confirmed_local',
    });

    const deployment = await prisma.otaDeployment.findUnique({
      where: { updateId },
    });
    expect(deployment?.status).toBe(OtaDeployStatus.CONFIRMED);
    expect(deployment?.status).not.toBe(OtaDeployStatus.SUCCESS);
    expect(deployment?.completedAt).toBeTruthy();

    const device = await prisma.device.findUnique({ where: { deviceId: DEVICE_ID } });
    expect(device?.otaFailureCount).toBe(0);
    expect(device?.appliedFirmwareVersion).toBeTruthy();
    expect(device?.status).toBe(DeviceStatus.OFFLINE);

    const movementPublishes = mockMqtt.publish.mock.calls.filter((c) =>
      isMovementCommandTopic(c[0]),
    );
    expect(movementPublishes).toEqual([]);
  });

  it('watchdog sin confirm remota → TIMED_OUT ≠ rollback; sin otaFailureCount; sin MQTT movimiento', async () => {
    const updateId = 'upd-confirm-timeout';
    const pendingSince = new Date(Date.now() - 16 * 60 * 1000);
    await seedFirmwareAndDeployment(prisma, {
      updateId,
      status: OtaDeployStatus.PENDING_CONFIRMATION,
      pendingConfirmationAt: pendingSince,
      deviceStatus: DeviceStatus.UPDATING,
    });

    const expired = await watchdog.tick(new Date());
    expect(expired).toBe(1);

    const deployment = await prisma.otaDeployment.findUnique({
      where: { updateId },
    });
    expect(deployment?.status).toBe(OtaDeployStatus.TIMED_OUT);
    expect(deployment?.detail).toBe(OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL);
    expect(deployment?.detail).not.toMatch(/roll.?back/i);

    const device = await prisma.device.findUnique({ where: { deviceId: DEVICE_ID } });
    expect(device?.otaFailureCount).toBe(0);
    expect(device?.status).toBe(DeviceStatus.OFFLINE);
    expect(device?.appliedFirmwareVersion).toBeNull();

    const movementPublishes = mockMqtt.publish.mock.calls.filter((c) =>
      isMovementCommandTopic(c[0]),
    );
    expect(movementPublishes).toEqual([]);
  });

  it('rolled_back reportado → ROLLED_BACK terminal; no publica comandos de proceso', async () => {
    const updateId = 'upd-rolled-back';
    await seedFirmwareAndDeployment(prisma, {
      updateId,
      status: OtaDeployStatus.PENDING_CONFIRMATION,
    });

    await events.emitAsync(MQTT_EVENTS.OTA_STATUS, {
      deviceId: DEVICE_ID,
      updateId,
      status: 'error',
      detail: 'rolled_back_local_health',
    });

    const deployment = await prisma.otaDeployment.findUnique({
      where: { updateId },
    });
    expect(deployment?.status).toBe(OtaDeployStatus.ROLLED_BACK);

    const device = await prisma.device.findUnique({ where: { deviceId: DEVICE_ID } });
    expect(device?.otaFailureCount).toBeGreaterThanOrEqual(1);

    expect(
      mockMqtt.publish.mock.calls.filter((c) => isMovementCommandTopic(c[0])),
    ).toEqual([]);
  });
});
