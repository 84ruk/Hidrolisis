/**
 * T052 — redactar sealed / trigger payload en logs.
 */
import {
  sanitizeForLog,
  sanitizeForLogDeep,
} from '../../src/common/utils/sanitize-log';

describe('sanitize-log sealed fields (T052)', () => {
  it('redacta triggerPayloadSealed y variantes', () => {
    const out = sanitizeForLog({
      action: 'ota.rollout.dispatch',
      triggerPayloadSealed: 'v1:gcm:SHOULD_NOT_LEAK',
      updateId: 'upd-1',
    });
    expect(out.triggerPayloadSealed).toBe('[REDACTED]');
    expect(out.updateId).toBe('upd-1');
    expect(JSON.stringify(out)).not.toContain('SHOULD_NOT_LEAK');
  });

  it('redacta nested sealed / plaintext', () => {
    const out = sanitizeForLogDeep({
      meta: {
        sealed: 'blob',
        plaintext: '{"url":"tok"}',
        deviceId: 'd1',
      },
    });
    expect((out.meta as Record<string, unknown>).sealed).toBe('[REDACTED]');
    expect((out.meta as Record<string, unknown>).plaintext).toBe('[REDACTED]');
    expect((out.meta as Record<string, unknown>).deviceId).toBe('d1');
  });
});
