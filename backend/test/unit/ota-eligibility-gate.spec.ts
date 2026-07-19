/**
 * T041 — Tests backend del gate OTA (test-first, pre-T042).
 *
 * Contrato T014: solo idle + fresco (≤ 90 s) + reasons [] → trigger MQTT.
 * active / unknown / stale → GATE_SKIPPED + cero ota/trigger.
 *
 * Fixtures incluyen campos de snapshot previstos para T042
 * (otaEligibility, otaEligibilityReasons, otaEligibilityReceivedAt).
 * El código productivo actual aún no los lee: casos skip quedan RED a propósito.
 *
 * Reloj: FIXED_NOW + Jest fake timers — ages absolutas respecto a ese instante
 * (30_000 / 90_000 / 90_001) para que T042 pueda evaluar frescura sin flaky.
 */
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { OtaService } from '../../src/ota/ota.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import { generateEphemeralP256KeyPair } from '../../src/ota/ota-manifest.crypto';
import { OTA_STATUS_GATE_SKIPPED } from '../../src/ota/ota-deploy-status.machine';

const DEVICE_ID = 'reactor-ota-gate-001';
const FIRMWARE_ID = 'fw-ota-gate-001';
const DEPLOYMENT_ID = 'dep-ota-gate-001';
const UPDATE_ID = 'upd-ota-gate-001';
const FRESHNESS_MS = 90_000;
/** Instante fijo UTC — toda frescura se mide respecto a este now. */
const FIXED_NOW = new Date('2026-07-19T18:00:00.000Z');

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

/** Estado final del deployment según create/update mockeados (contrato T042). */
function resolveDeploymentOutcome(mockPrisma: {
  otaDeployment: {
    create: jest.Mock;
    update: jest.Mock;
  };
}): { status: string | undefined; detail: string | null | undefined } {
  const updates = mockPrisma.otaDeployment.update.mock.calls as Array<
    [{ data: { status?: string; detail?: string | null } }]
  >;
  if (updates.length > 0) {
    const last = updates[updates.length - 1][0].data;
    return { status: last.status, detail: last.detail };
  }
  const creates = mockPrisma.otaDeployment.create.mock.calls as Array<
    [{ data: { status?: string; detail?: string | null } }]
  >;
  const created = creates[0]?.[0]?.data;
  return { status: created?.status, detail: created?.detail ?? null };
}

describe('OtaService.deploy eligibility gate (T041 test-first)', () => {
  let service: OtaService;
  let mockPrisma: {
    firmwareRelease: { findUnique: jest.Mock };
    device: { findUnique: jest.Mock };
    otaDeployment: { create: jest.Mock; update: jest.Mock };
  };
  let mockMqtt: { publish: jest.Mock };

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
  });

  afterEach(() => {
    service?.onModuleDestroy();
    jest.useRealTimers();
  });

  function deviceRow(snap: SnapshotFixture) {
    const receivedAt =
      snap.receivedAtAgeMs === null
        ? null
        : new Date(FIXED_NOW.getTime() - snap.receivedAtAgeMs);
    return {
      deviceId: DEVICE_ID,
      isAllowed: true,
      // Snapshot T042 (aún no en schema productivo; fixture de contrato)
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

    await service.deploy(FIRMWARE_ID, DEVICE_ID);

    expect(countOtaTriggerPublishes(mockMqtt.publish)).toBe(1);
    expect(mockMqtt.publish.mock.calls[0][0]).toBe(
      `reactor/${DEVICE_ID}/ota/trigger`,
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

  it('active → GATE_SKIPPED + cero ota/trigger (RED pre-T042)', async () => {
    await setupWithSnapshot({
      otaEligibility: 'active',
      otaEligibilityReasons: ['edge_state_active'],
      receivedAtAgeMs: 10_000,
    });

    await service.deploy(FIRMWARE_ID, DEVICE_ID);

    expect(countOtaTriggerPublishes(mockMqtt.publish)).toBe(0);
    const outcome = resolveDeploymentOutcome(mockPrisma);
    expect(outcome.status).toBe(OTA_STATUS_GATE_SKIPPED);
    // detail: campo canónico OtaDeployment.detail — razón estable T014
    expect(outcome.detail).toBe('edge_state_active');
  });

  it('unknown → GATE_SKIPPED + cero ota/trigger (RED pre-T042)', async () => {
    await setupWithSnapshot({
      otaEligibility: 'unknown',
      otaEligibilityReasons: ['edge_state_unknown'],
      receivedAtAgeMs: 10_000,
    });

    await service.deploy(FIRMWARE_ID, DEVICE_ID);

    expect(countOtaTriggerPublishes(mockMqtt.publish)).toBe(0);
    const outcome = resolveDeploymentOutcome(mockPrisma);
    expect(outcome.status).toBe(OTA_STATUS_GATE_SKIPPED);
    expect(outcome.detail).toBe('edge_state_unknown');
  });

  it('snapshot stale (>90s) → GATE_SKIPPED + cero ota/trigger (RED pre-T042)', async () => {
    await setupWithSnapshot({
      otaEligibility: 'idle',
      otaEligibilityReasons: [],
      receivedAtAgeMs: 90_001,
    });

    await service.deploy(FIRMWARE_ID, DEVICE_ID);

    expect(countOtaTriggerPublishes(mockMqtt.publish)).toBe(0);
    const outcome = resolveDeploymentOutcome(mockPrisma);
    expect(outcome.status).toBe(OTA_STATUS_GATE_SKIPPED);
    expect(outcome.detail).toBe('edge_snapshot_stale');
  });
});
