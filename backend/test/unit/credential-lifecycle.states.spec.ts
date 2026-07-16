import {
  applyTransition,
  canAcceptConnected,
  canAcceptProofHeartbeat,
  canRecoverOrAuthActiveRotation,
  canStartNewRotation,
  isNonTerminalStatus,
  isPendingAuthEligible,
  isProofTripleValid,
  isTerminalStatus,
  NON_TERMINAL_STATUSES,
  PENDING_AUTH_ELIGIBLE_STATUSES,
  retainsBothHashes,
  TERMINAL_STATUSES,
  type CredentialLifecycleStatus,
} from '../../src/credential-lifecycle/credential-lifecycle.states';

describe('credential-lifecycle.states', () => {
  describe('terminal / non-terminal', () => {
    it('clasifica no-terminales y terminales', () => {
      for (const s of NON_TERMINAL_STATUSES) {
        expect(isNonTerminalStatus(s)).toBe(true);
        expect(isTerminalStatus(s)).toBe(false);
      }
      for (const s of TERMINAL_STATUSES) {
        expect(isTerminalStatus(s)).toBe(true);
        expect(isNonTerminalStatus(s)).toBe(false);
      }
    });
  });

  describe('transiciones válidas', () => {
    const happy: Array<{
      from: CredentialLifecycleStatus;
      event: Parameters<typeof applyTransition>[1];
      to: CredentialLifecycleStatus;
    }> = [
      { from: 'pending_delivery', event: 'prepare_published', to: 'pending_device_save' },
      { from: 'pending_device_save', event: 'saved_ok', to: 'pending_broker_cutover' },
      { from: 'pending_broker_cutover', event: 'commit_published', to: 'pending_proof' },
      { from: 'pending_proof', event: 'proof_triple_ok', to: 'pending_finalize' },
      { from: 'pending_finalize', event: 'finalized', to: 'completed' },
    ];

    it.each(happy)('$from + $event → $to', ({ from, event, to }) => {
      const r = applyTransition(from, event);
      expect(r).toEqual({ ok: true, next: to, changed: true });
    });

    it('pending_finalize + finalize_timeout → failed_needs_operator (conserva hashes)', () => {
      const r = applyTransition('pending_finalize', 'finalize_timeout');
      expect(r).toEqual({
        ok: true,
        next: 'failed_needs_operator',
        changed: true,
      });
      expect(retainsBothHashes('pending_finalize')).toBe(true);
    });
  });

  describe('transiciones inválidas', () => {
    it('no salta de pending_delivery a completed', () => {
      const r = applyTransition('pending_delivery', 'finalized');
      expect(r.ok).toBe(false);
    });

    it('no acepta saved_ok en pending_proof', () => {
      const r = applyTransition('pending_proof', 'saved_ok');
      expect(r.ok).toBe(false);
    });
  });

  describe('idempotencia finalize / finalized duplicados', () => {
    it('finalized duplicado en completed es no-op', () => {
      const r = applyTransition('completed', 'finalized');
      expect(r).toEqual({ ok: true, next: 'completed', changed: false });
    });

    it('proof_triple_ok duplicado en pending_finalize es no-op', () => {
      const r = applyTransition('pending_finalize', 'proof_triple_ok');
      expect(r).toEqual({
        ok: true,
        next: 'pending_finalize',
        changed: false,
      });
    });

    it('mensajes tardíos tras aborted son no-op', () => {
      expect(applyTransition('aborted', 'finalized')).toEqual({
        ok: true,
        next: 'aborted',
        changed: false,
      });
      expect(applyTransition('aborted', 'saved_ok')).toEqual({
        ok: true,
        next: 'aborted',
        changed: false,
      });
    });
  });

  describe('pending auth eligibility', () => {
    it('deniega pending en pending_device_save y pending_delivery', () => {
      expect(isPendingAuthEligible('pending_device_save')).toBe(false);
      expect(isPendingAuthEligible('pending_delivery')).toBe(false);
    });

    it('permite pending en cutover, proof y finalize', () => {
      for (const s of PENDING_AUTH_ELIGIBLE_STATUSES) {
        expect(isPendingAuthEligible(s)).toBe(true);
      }
    });
  });

  describe('proof clocks (Nest reception)', () => {
    const t0 = new Date('2026-07-16T12:00:00.000Z');
    const t1 = new Date('2026-07-16T12:00:01.000Z');
    const t2 = new Date('2026-07-16T12:00:02.000Z');

    it('válido si pendingAuthAt ≤ connectedAt < proofHeartbeatAt', () => {
      expect(
        isProofTripleValid({
          pendingAuthAt: t0,
          connectedAt: t1,
          proofHeartbeatAt: t2,
        }),
      ).toBe(true);
      expect(
        isProofTripleValid({
          pendingAuthAt: t0,
          connectedAt: t0,
          proofHeartbeatAt: t1,
        }),
      ).toBe(true);
    });

    it('heartbeat viejo (≤ connectedAt) no completa', () => {
      expect(
        isProofTripleValid({
          pendingAuthAt: t0,
          connectedAt: t1,
          proofHeartbeatAt: t1,
        }),
      ).toBe(false);
      expect(
        isProofTripleValid({
          pendingAuthAt: t0,
          connectedAt: t1,
          proofHeartbeatAt: t0,
        }),
      ).toBe(false);
      expect(canAcceptProofHeartbeat(t1, t1)).toBe(false);
      expect(canAcceptProofHeartbeat(t1, t0)).toBe(false);
      expect(canAcceptProofHeartbeat(t1, t2)).toBe(true);
    });

    it('connected sin pendingAuthAt no avanza', () => {
      expect(canAcceptConnected(null)).toBe(false);
      expect(canAcceptConnected(undefined)).toBe(false);
      expect(canAcceptConnected(t0)).toBe(true);
    });

    it('auth o heartbeat aislados no bastan', () => {
      expect(
        isProofTripleValid({
          pendingAuthAt: t0,
          connectedAt: null,
          proofHeartbeatAt: null,
        }),
      ).toBe(false);
      expect(
        isProofTripleValid({
          pendingAuthAt: null,
          connectedAt: t1,
          proofHeartbeatAt: t2,
        }),
      ).toBe(false);
    });
  });

  describe('feature flag', () => {
    it('flag false bloquea start nuevo', () => {
      expect(canStartNewRotation(false)).toBe(false);
      expect(canStartNewRotation(true)).toBe(true);
    });

    it('flag false con rotación activa no rompe recovery/auth', () => {
      for (const s of NON_TERMINAL_STATUSES) {
        expect(canRecoverOrAuthActiveRotation(false, s)).toBe(true);
      }
      expect(canRecoverOrAuthActiveRotation(false, 'completed')).toBe(false);
      expect(canRecoverOrAuthActiveRotation(true, 'completed')).toBe(true);
    });
  });

  describe('retainsBothHashes', () => {
    it('pending_finalize conserva ambos hashes', () => {
      expect(retainsBothHashes('pending_finalize')).toBe(true);
    });
  });
});
