/**
 * T051 — Policy pura: W1 formula, memberships, promote gates, pause/resume idempotency.
 */
import {
  assertCanPromote,
  assertControlAllowsMutation,
  buildMembershipPlans,
  computeW1Size,
  isDeployInFlight,
  isGateSkipped,
  isWaveSuccessful,
  maxInFlightForWave,
  membershipOccupiesInFlightSlot,
  nextControlAfterCancel,
  nextControlAfterPause,
  nextControlAfterResume,
  nextControlAfterUnblock,
  requireNonEmptyTenantId,
  summarizeWaveCohortCounts,
} from '../../src/ota/ota-rollout.policy';

describe('ota-rollout.policy (T051)', () => {
  describe('computeW1Size', () => {
    it('0 elegibles → 0', () => {
      expect(computeW1Size(0)).toBe(0);
    });
    it('1 elegible → 1', () => {
      expect(computeW1Size(1)).toBe(1);
    });
    it('20 elegibles → ceil(5%)=1 → max(1,1)=1 → min(3,1)=1', () => {
      expect(computeW1Size(20)).toBe(1);
    });
    it('60 elegibles → ceil(3)=3 → min(3,3)=3', () => {
      expect(computeW1Size(60)).toBe(3);
    });
    it('100 elegibles → ceil(5)=5 → min(3,5)=3', () => {
      expect(computeW1Size(100)).toBe(3);
    });
  });

  describe('buildMembershipPlans', () => {
    it('congela W0/W1/W2 determinista; un device una vez', () => {
      const target = ['d0', 'd1', 'd2', 'd3', 'd4'];
      const plans = buildMembershipPlans(target, ['d0']);
      expect(plans.map((p) => p.deviceId)).toEqual(target);
      expect(plans.filter((p) => p.wave === 'W0').map((p) => p.deviceId)).toEqual([
        'd0',
      ]);
      // elegibles=4 → W1_size=1 → primer elegible d1
      expect(plans.filter((p) => p.wave === 'W1').map((p) => p.deviceId)).toEqual([
        'd1',
      ]);
      expect(plans.filter((p) => p.wave === 'W2').map((p) => p.deviceId)).toEqual([
        'd2',
        'd3',
        'd4',
      ]);
    });

    it('rechaza w0 fuera de target', () => {
      expect(() => buildMembershipPlans(['a'], ['b'])).toThrow(
        'w0_not_subset_of_target',
      );
    });

    it('rechaza duplicados en target', () => {
      expect(() => buildMembershipPlans(['a', 'a'], [])).toThrow(
        'target_device_ids_duplicate_or_empty',
      );
    });
  });

  describe('contabilidad', () => {
    it('GATE_SKIPPED no es in-flight', () => {
      expect(isDeployInFlight('GATE_SKIPPED')).toBe(false);
      expect(isGateSkipped('GATE_SKIPPED')).toBe(true);
      expect(isDeployInFlight('DOWNLOADING')).toBe(true);
    });

    it('CLAIMED ocupa slot aunque deploy aún PENDING (T052)', () => {
      expect(
        membershipOccupiesInFlightSlot({
          dispatchState: 'CLAIMED',
          deployStatus: 'PENDING',
        }),
      ).toBe(true);
      expect(
        membershipOccupiesInFlightSlot({
          dispatchState: 'PENDING',
          deployStatus: null,
        }),
      ).toBe(false);
      expect(
        membershipOccupiesInFlightSlot({
          dispatchState: 'PUBLISHED',
          deployStatus: 'CONFIRMED',
        }),
      ).toBe(false);
      expect(
        membershipOccupiesInFlightSlot({
          dispatchState: 'PUBLISHED',
          deployStatus: 'DOWNLOADING',
        }),
      ).toBe(true);
    });

    it('wave exitosa solo con CONFIRMED (o excluded)', () => {
      expect(
        isWaveSuccessful([
          { excluded: false, deployStatus: 'CONFIRMED' },
          { excluded: true, deployStatus: 'GATE_SKIPPED' },
        ]),
      ).toBe(true);
      expect(
        isWaveSuccessful([{ excluded: false, deployStatus: 'GATE_SKIPPED' }]),
      ).toBe(false);
      expect(
        isWaveSuccessful([{ excluded: false, deployStatus: null }]),
      ).toBe(false);
    });

    it('summarizeWaveCohortCounts: in-flight / skip / terminal (T054)', () => {
      const c = summarizeWaveCohortCounts([
        { dispatchState: 'CLAIMED', deployStatus: 'PENDING' },
        { dispatchState: 'PUBLISHED', deployStatus: 'DOWNLOADING' },
        { dispatchState: 'PUBLISHED', deployStatus: 'CONFIRMED' },
        { dispatchState: 'SKIPPED', deployStatus: 'GATE_SKIPPED' },
        { dispatchState: 'PUBLISHED', deployStatus: 'TIMED_OUT' },
        { dispatchState: 'PUBLISHED', deployStatus: 'FAILED' },
        { dispatchState: 'PUBLISHED', deployStatus: 'ROLLED_BACK' },
        { dispatchState: 'PENDING', deployStatus: null },
        { excluded: true, dispatchState: 'PENDING', deployStatus: null },
      ]);
      expect(c).toEqual({
        confirmed: 1,
        gateSkipped: 1,
        timedOut: 1,
        rolledBack: 1,
        failed: 1,
        inFlight: 2,
        pendingDispatch: 1,
        other: 0,
      });
    });
  });

  describe('promote / pause / resume', () => {
    it('cero auto-promote: require RUNNING + wave OK', () => {
      expect(
        assertCanPromote({
          controlStatus: 'DRAFT',
          currentWaveSuccessful: true,
          currentWave: 'W0',
        }).ok,
      ).toBe(false);
      expect(
        assertCanPromote({
          controlStatus: 'RUNNING',
          currentWaveSuccessful: false,
          currentWave: 'W0',
        }).ok,
      ).toBe(false);
      const ok = assertCanPromote({
        controlStatus: 'RUNNING',
        currentWaveSuccessful: true,
        currentWave: 'W0',
      });
      expect(ok).toEqual({ ok: true, nextWave: 'W1' });
    });

    it('pause/resume idempotentes', () => {
      expect(nextControlAfterPause('RUNNING')).toBe('PAUSED');
      expect(nextControlAfterPause('PAUSED')).toBe('PAUSED');
      expect(nextControlAfterResume('PAUSED')).toBe('RUNNING');
      expect(nextControlAfterResume('RUNNING')).toBe('RUNNING');
      expect(() => nextControlAfterResume('BLOCKED')).toThrow(
        'resume_invalid_from_BLOCKED',
      );
    });

    it('cancel / unblock / estados terminales', () => {
      expect(nextControlAfterCancel('RUNNING')).toBe('CANCELLED');
      expect(() => nextControlAfterCancel('COMPLETED')).toThrow();
      expect(nextControlAfterUnblock('BLOCKED', 'PAUSED', 'ev-1')).toBe(
        'PAUSED',
      );
      expect(() => nextControlAfterUnblock('RUNNING', 'PAUSED', 'x')).toThrow();
      expect(() => nextControlAfterUnblock('BLOCKED', 'PAUSED', '')).toThrow();
      expect(() =>
        assertControlAllowsMutation('PAUSED', 'promote'),
      ).toThrow();
      expect(() =>
        assertControlAllowsMutation('BLOCKED', 'start'),
      ).toThrow();
      expect(() => requireNonEmptyTenantId(null)).toThrow('tenant_id_required');
      expect(() => requireNonEmptyTenantId('')).toThrow('tenant_id_required');
    });

    it('maxInFlight W0/W1=1 W2=3', () => {
      expect(maxInFlightForWave('W0')).toBe(1);
      expect(maxInFlightForWave('W1')).toBe(1);
      expect(maxInFlightForWave('W2')).toBe(3);
    });
  });
});
