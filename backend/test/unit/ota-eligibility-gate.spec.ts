/**
 * T041/T042 — Tests backend del gate OTA.
 *
 * Contrato T014: solo idle + fresco (≤ 90 s) + reasons [] → trigger MQTT.
 * active / unknown / stale → GATE_SKIPPED + cero ota/trigger.
 *
 * Reloj: FIXED_NOW + Jest fake timers — ages absolutas respecto a ese instante
 * (30_000 / 90_000 / 90_001) para que la frescura no sea flaky.
 */
import { createHash, randomBytes } from 'crypto';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { OtaService } from '../../src/ota/ota.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import { generateEphemeralP256KeyPair } from '../../src/ota/ota-manifest.crypto';
import { OTA_STATUS_GATE_SKIPPED } from '../../src/ota/ota-deploy-status.machine';

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return {
    ...actual,
    randomBytes: jest.fn((size: number, ...rest: unknown[]) =>
      (actual.randomBytes as (...a: unknown[]) => Buffer)(size, ...rest),
    ),
  };
});

const DEVICE_ID = 'reactor-ota-gate-001';
const FIRMWARE_ID = 'fw-ota-gate-001';
const DEPLOYMENT_ID = 'dep-ota-gate-001';
const UPDATE_ID = 'upd-ota-gate-001';
const FRESHNESS_MS = 90_000;
/** Instante fijo UTC — toda frescura se mide respecto a este now. */
const FIXED_NOW = new Date('2026-07-19T18:00:00.000Z');

/** Entropy fija: allow → sha256(hex) canjeable; skip → hex crudo sin preimagen. */
const FIXED_ENTROPY = Buffer.alloc(32, 0xab);
const FIXED_ENTROPY_HEX = FIXED_ENTROPY.toString('hex');

const eph = generateEphemeralP256KeyPair();

type SnapshotFixture = {
  otaEligibility: 'idle' | 'active' | 'unknown' | null;
  otaEligibilityReasons: string[] | null;
  /** ms before FIXED_NOW; null = absent */
  receivedAtAgeMs: number | null;
};

function countOtaTriggerPublishes(publish: jest.Mock): number {
  return publish.mock.calls.filter(
    (call) =>
      typeof call[0] === 'string' &&
      (call[0] as string).endsWith('/ota/trigger'),
  ).length;
}

describe('OtaService.deploy eligibility gate (T041/T042)', () => {
  let service: OtaService;
  let mockPrisma: {
    firmwareRelease: { findUnique: jest.Mock };
    device: { findUnique: jest.Mock };
    otaDeployment: { create: jest.Mock; update: jest.Mock };
  };
  let mockMqtt: { publish: jest.Mock };
  const randomBytesMock = randomBytes as unknown as jest.Mock;

  const firmwareRow = {
    id: FIRMWARE_ID,
    version: '1.0.3',
    versionInt: 10003,
    sha256: 'a'.repeat(64),
    fileSize: 128,
    targetBoard: 'esp32-s3-devkitc-1',
  };

  beforeEach(() => {
    jest.useFakeTimers({ now: FIXED_NOW });
    randomBytesMock.mockImplementation((size: number) =>
      jest.requireActual<typeof import('crypto')>('crypto').randomBytes(size),
    );
  });

  afterEach(() => {
    service?.onModuleDestroy();
    jest.useRealTimers();
    randomBytesMock.mockReset();
  });

  function deviceRow(snap: SnapshotFixture) {
    const receivedAt =
      snap.receivedAtAgeMs === null
        ? null
        : new Date(FIXED_NOW.getTime() - snap.receivedAtAgeMs);
    return {
      deviceId: DEVICE_ID,
      isAllowed: true,
      otaEligibility: snap.otaEligibility,
      otaEligibilityReasons: snap.otaEligibilityReasons,
      otaEligibilityReceivedAt: receivedAt,
    };
  }

  async function setupWithSnapshot(snap: SnapshotFixture): Promise<void> {
    mockPrisma = {
      firmwareRelease: {
        findUnique: jest.fn().mockResolvedValue(firmwareRow),
      },
      device: {
        findUnique: jest.fn().mockResolvedValue(deviceRow(snap)),
      },
      otaDeployment: {
        create: jest.fn().mockResolvedValue({
          id: DEPLOYMENT_ID,
          updateId: UPDATE_ID,
          deployedAt: new Date(FIXED_NOW),
          tokenExpiresAt: new Date(FIXED_NOW.getTime() + 60_000),
        }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    mockMqtt = { publish: jest.fn() };

    const mockConfig = {
      get: jest.fn((key: string) => {
        const map: Record<string, unknown> = {
          'ota.baseUrl': 'http://localhost:3001',
          'ota.tokenExpiryMinutes': 60,
          'ota.remoteConfirmTimeoutMinutes': 15,
          'ota.confirmWatchdogIntervalMs': 60_000,
          'ota.storagePath': '/tmp/ota-t041',
          'ota.manifestWindowMinutes': 15,
          'ota.manifestKeyId': 'root-test-t041',
          'ota.manifestChannel': 'stable',
          'ota.manifestPrivateKeyPem': eph.privateKeyPem,
          'ota.downloadHostAllowlist': 'localhost,127.0.0.1',
        };
        return map[key];
      }),
    };

    const module = await Test.createTestingModule({
      providers: [
        OtaService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MqttService, useValue: mockMqtt },
        { provide: ConfigService, useValue: mockConfig },
      ],
    }).compile();

    service = module.get(OtaService);
  }

  it('idle + reasons [] + fresco (<90s) → publica ota/trigger una vez', async () => {
    await setupWithSnapshot({
      otaEligibility: 'idle',
      otaEligibilityReasons: [],
      receivedAtAgeMs: 30_000,
    });
    randomBytesMock.mockReturnValue(FIXED_ENTROPY);

    const result = await service.deploy(FIRMWARE_ID, DEVICE_ID);

    expect(countOtaTriggerPublishes(mockMqtt.publish)).toBe(1);
    expect(mockMqtt.publish.mock.calls[0][0]).toBe(
      `reactor/${DEVICE_ID}/ota/trigger`,
    );
    const payload = JSON.parse(mockMqtt.publish.mock.calls[0][1] as string) as {
      url: string;
    };
    expect(payload.url).toBe(
      `http://localhost:3001/ota/download/${FIXED_ENTROPY_HEX}`,
    );
    const createData = mockPrisma.otaDeployment.create.mock.calls[0][0].data;
    expect(createData.downloadTokenHash).toBe(
      createHash('sha256').update(FIXED_ENTROPY_HEX).digest('hex'),
    );
    expect(result).toEqual(
      expect.objectContaining({
        status: 'PENDING',
        tokenExpiresAt: expect.any(Date),
        expiresAt: expect.any(String),
      }),
    );
  });

  it('idle + reasons [] + exactamente 90s (≤90_000 inclusivo) → publica ota/trigger', async () => {
    await setupWithSnapshot({
      otaEligibility: 'idle',
      otaEligibilityReasons: [],
      receivedAtAgeMs: FRESHNESS_MS,
    });

    await service.deploy(FIRMWARE_ID, DEVICE_ID);

    expect(countOtaTriggerPublishes(mockMqtt.publish)).toBe(1);
  });

  async function expectGateSkipped(
    snap: SnapshotFixture,
    detail: string,
  ): Promise<void> {
    await setupWithSnapshot(snap);
    randomBytesMock.mockReturnValue(FIXED_ENTROPY);

    const result = await service.deploy(FIRMWARE_ID, DEVICE_ID);

    expect(countOtaTriggerPublishes(mockMqtt.publish)).toBe(0);
    expect(mockMqtt.publish).not.toHaveBeenCalled();
    expect(result).toEqual({
      deploymentId: DEPLOYMENT_ID,
      updateId: UPDATE_ID,
      firmwareVersion: '1.0.3',
      deviceId: DEVICE_ID,
      status: OTA_STATUS_GATE_SKIPPED,
      detail,
    });
    expect(result).not.toHaveProperty('tokenExpiresAt');
    expect(result).not.toHaveProperty('expiresAt');
    expect(result).not.toHaveProperty('deployedAt');

    const createData = mockPrisma.otaDeployment.create.mock.calls[0][0].data;
    expect(createData.status).toBe(OTA_STATUS_GATE_SKIPPED);
    expect(createData.detail).toBe(detail);
    expect(createData.tokenExpiresAt).toEqual(FIXED_NOW);
    // Skip: entropy cruda en downloadTokenHash — NO sha256(plainToken).
    expect(createData.downloadTokenHash).toBe(FIXED_ENTROPY_HEX);
    expect(createData.downloadTokenHash).not.toBe(
      createHash('sha256').update(FIXED_ENTROPY_HEX).digest('hex'),
    );
  }

  it('active → GATE_SKIPPED sin plainToken ni expiry de descarga', async () => {
    await expectGateSkipped(
      {
        otaEligibility: 'active',
        otaEligibilityReasons: ['edge_state_active'],
        receivedAtAgeMs: 10_000,
      },
      'edge_state_active',
    );
  });

  it('unknown → GATE_SKIPPED sin plainToken ni expiry de descarga', async () => {
    await expectGateSkipped(
      {
        otaEligibility: 'unknown',
        otaEligibilityReasons: ['edge_state_unknown'],
        receivedAtAgeMs: 10_000,
      },
      'edge_state_unknown',
    );
  });

  it('snapshot stale (>90s) → GATE_SKIPPED sin plainToken ni expiry de descarga', async () => {
    await expectGateSkipped(
      {
        otaEligibility: 'idle',
        otaEligibilityReasons: [],
        receivedAtAgeMs: 90_001,
      },
      'edge_snapshot_stale',
    );
  });
});
