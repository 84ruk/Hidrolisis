/**
 * Unit tests — ota-eligibility-gate (023 T042).
 */
import {
  evaluateOtaEligibilityGate,
  parseOtaEligibilityFromHeartbeat,
  OTA_ELIGIBILITY_FRESHNESS_MS,
} from '../../src/ota/ota-eligibility-gate';

const FIXED_NOW = new Date('2026-07-19T18:00:00.000Z');

describe('parseOtaEligibilityFromHeartbeat', () => {
  it('acepta idle con reasons []', () => {
    expect(
      parseOtaEligibilityFromHeartbeat({
        otaEligibility: 'idle',
        otaEligibilityReasons: [],
      }),
    ).toEqual({ ok: true, eligibility: 'idle', reasons: [] });
  });

  it('rechaza idle con reasons no vacías', () => {
    expect(
      parseOtaEligibilityFromHeartbeat({
        otaEligibility: 'idle',
        otaEligibilityReasons: ['edge_state_active'],
      }).ok,
    ).toBe(false);
  });

  it('rechaza active sin reasons', () => {
    expect(
      parseOtaEligibilityFromHeartbeat({
        otaEligibility: 'active',
        otaEligibilityReasons: [],
      }).ok,
    ).toBe(false);
  });

  it('rechaza ausente', () => {
    expect(parseOtaEligibilityFromHeartbeat({}).ok).toBe(false);
  });
});

describe('evaluateOtaEligibilityGate', () => {
  it('permite idle fresco ≤90s', () => {
    const r = evaluateOtaEligibilityGate(
      {
        otaEligibility: 'idle',
        otaEligibilityReasons: [],
        otaEligibilityReceivedAt: new Date(
          FIXED_NOW.getTime() - OTA_ELIGIBILITY_FRESHNESS_MS,
        ),
      },
      FIXED_NOW,
    );
    expect(r).toEqual({ allow: true });
  });

  it('stale >90s → edge_snapshot_stale', () => {
    const r = evaluateOtaEligibilityGate(
      {
        otaEligibility: 'idle',
        otaEligibilityReasons: [],
        otaEligibilityReceivedAt: new Date(
          FIXED_NOW.getTime() - (OTA_ELIGIBILITY_FRESHNESS_MS + 1),
        ),
      },
      FIXED_NOW,
    );
    expect(r).toEqual({ allow: false, detail: 'edge_snapshot_stale' });
  });
});
