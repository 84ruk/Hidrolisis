import {
  isRemoteConfirmTimedOut,
  OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES,
  OTA_REMOTE_CONFIRM_TIMEOUT_MS,
  OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL,
} from '../../src/ota/ota-remote-confirm.policy';
import {
  isOtaDeployFailureCount,
  isOtaDeployTerminal,
  resolveOtaDeployStatusUpdate,
} from '../../src/ota/ota-deploy-status.machine';

describe('ota-remote-confirm.policy (023 T025)', () => {
  it('adopta 15 min ADR-B1 §7', () => {
    expect(OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES).toBe(15);
    expect(OTA_REMOTE_CONFIRM_TIMEOUT_MS).toBe(15 * 60 * 1000);
  });

  it('detail de watchdog no afirma rollback', () => {
    expect(OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL).toBe(
      'remote_confirmation_timed_out',
    );
    expect(OTA_REMOTE_CONFIRM_TIMED_OUT_DETAIL).not.toMatch(/roll.?back/i);
  });

  it('TIMED_OUT es terminal y no incrementa failure count', () => {
    expect(isOtaDeployTerminal('TIMED_OUT')).toBe(true);
    expect(isOtaDeployFailureCount('TIMED_OUT')).toBe(false);
  });

  it('PENDING_CONFIRMATION → timed_out → TIMED_OUT', () => {
    const r = resolveOtaDeployStatusUpdate('PENDING_CONFIRMATION', 'timed_out');
    expect(r).toEqual({ ok: true, next: 'TIMED_OUT', terminal: true });
  });

  describe('isRemoteConfirmTimedOut', () => {
    const t0 = new Date('2026-07-19T12:00:00.000Z');

    it('false si no hay pendingConfirmationAt (no inventa rollback ni timeout)', () => {
      expect(isRemoteConfirmTimedOut(null, t0)).toBe(false);
      expect(isRemoteConfirmTimedOut(undefined, t0)).toBe(false);
    });

    it('false dentro de la ventana', () => {
      const started = new Date(t0.getTime() - 14 * 60 * 1000);
      expect(isRemoteConfirmTimedOut(started, t0)).toBe(false);
    });

    it('true al cumplir o superar timeout documentado', () => {
      const started = new Date(t0.getTime() - 15 * 60 * 1000);
      expect(isRemoteConfirmTimedOut(started, t0)).toBe(true);
      const overdue = new Date(t0.getTime() - 16 * 60 * 1000);
      expect(isRemoteConfirmTimedOut(overdue, t0)).toBe(true);
    });

    it('respeta timeoutMs explícito (tests / override)', () => {
      const started = new Date(t0.getTime() - 1000);
      expect(isRemoteConfirmTimedOut(started, t0, 500)).toBe(true);
      expect(isRemoteConfirmTimedOut(started, t0, 2000)).toBe(false);
    });
  });
});
