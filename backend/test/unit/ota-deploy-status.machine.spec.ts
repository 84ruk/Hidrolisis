import {
  isOtaDeployFailureCount,
  isOtaDeploySuccess,
  isOtaDeployTerminal,
  mapDeviceOtaStatusPayload,
  resolveOtaDeployStatusUpdate,
} from '../../src/ota/ota-deploy-status.machine';

describe('ota-deploy-status.machine (023 §8 / T021)', () => {
  describe('mapDeviceOtaStatusPayload', () => {
    it('rebooting → PENDING_CONFIRMATION', () => {
      expect(mapDeviceOtaStatusPayload('rebooting')).toBe('PENDING_CONFIRMATION');
    });

    it('success → CONFIRMED (no SUCCESS legacy)', () => {
      expect(mapDeviceOtaStatusPayload('success')).toBe('CONFIRMED');
      expect(mapDeviceOtaStatusPayload('success', 'boot_confirmed_local')).toBe(
        'CONFIRMED',
      );
    });

    it('error + rolled_back detail → ROLLED_BACK', () => {
      expect(mapDeviceOtaStatusPayload('error', 'rolled_back_local_health')).toBe(
        'ROLLED_BACK',
      );
    });

    it('error genérico → FAILED', () => {
      expect(mapDeviceOtaStatusPayload('error', 'SHA256 no coincide')).toBe('FAILED');
    });

    it('timed_out → TIMED_OUT (remoto no confirmado ≠ rollback)', () => {
      expect(mapDeviceOtaStatusPayload('timed_out')).toBe('TIMED_OUT');
    });

    it('skipped → GATE_SKIPPED', () => {
      expect(mapDeviceOtaStatusPayload('skipped')).toBe('GATE_SKIPPED');
    });
  });

  describe('resolveOtaDeployStatusUpdate', () => {
    it('PENDING → downloading → DOWNLOADING', () => {
      const r = resolveOtaDeployStatusUpdate('PENDING', 'downloading');
      expect(r).toEqual({ ok: true, next: 'DOWNLOADING', terminal: false });
    });

    it('APPLYING → rebooting → PENDING_CONFIRMATION', () => {
      const r = resolveOtaDeployStatusUpdate('APPLYING', 'rebooting');
      expect(r).toEqual({
        ok: true,
        next: 'PENDING_CONFIRMATION',
        terminal: false,
      });
    });

    it('PENDING_CONFIRMATION → success → CONFIRMED terminal', () => {
      const r = resolveOtaDeployStatusUpdate(
        'PENDING_CONFIRMATION',
        'success',
        'boot_confirmed_local',
      );
      expect(r).toEqual({ ok: true, next: 'CONFIRMED', terminal: true });
      expect(isOtaDeploySuccess('CONFIRMED')).toBe(true);
    });

    it('PENDING_CONFIRMATION → error rolled_back → ROLLED_BACK terminal', () => {
      const r = resolveOtaDeployStatusUpdate(
        'PENDING_CONFIRMATION',
        'error',
        'rolled_back_local_health',
      );
      expect(r).toEqual({ ok: true, next: 'ROLLED_BACK', terminal: true });
      expect(isOtaDeployFailureCount('ROLLED_BACK')).toBe(true);
    });

    it('no sobrescribe CONFIRMED con timed_out', () => {
      const r = resolveOtaDeployStatusUpdate('CONFIRMED', 'timed_out');
      expect(r).toEqual({ ok: false, reason: 'terminal' });
    });

    it('no sobrescribe ROLLED_BACK con success', () => {
      const r = resolveOtaDeployStatusUpdate('ROLLED_BACK', 'success');
      expect(r).toEqual({ ok: false, reason: 'terminal' });
    });

    it('TIMED_OUT es terminal y no implica rollback en device', () => {
      expect(isOtaDeployTerminal('TIMED_OUT')).toBe(true);
      expect(isOtaDeploySuccess('TIMED_OUT')).toBe(false);
      expect(isOtaDeployFailureCount('TIMED_OUT')).toBe(false);
    });

    it('legacy SUCCESS/ERROR/SKIPPED siguen terminales', () => {
      expect(isOtaDeployTerminal('SUCCESS')).toBe(true);
      expect(isOtaDeployTerminal('ERROR')).toBe(true);
      expect(isOtaDeployTerminal('SKIPPED')).toBe(true);
      expect(isOtaDeploySuccess('SUCCESS')).toBe(true);
    });
  });
});
