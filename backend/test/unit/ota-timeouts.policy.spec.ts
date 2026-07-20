/**
 * T012 — Invariante tokenExpiresAt ≤ manifestExpiresAt (cualquier config).
 */
import {
  OTA_HTTP_INACTIVITY_TIMEOUT_MS,
  OTA_MANIFEST_WINDOW_MINUTES_DEFAULT,
  OTA_TOKEN_EXPIRY_MINUTES_DEFAULT,
  computeOtaDownloadDeadlines,
} from '../../src/ota/ota-timeouts.policy';

describe('ota-timeouts.policy (T012)', () => {
  const now = new Date('2026-07-19T18:00:00.000Z');

  function expectTokenNotAfterManifest(
    d: ReturnType<typeof computeOtaDownloadDeadlines>,
  ) {
    expect(d.tokenExpiresAt.getTime()).toBeLessThanOrEqual(
      d.manifestExpiresAt.getTime(),
    );
  }

  it('defaults congelados: manifest=token=15; HTTP inactivity=60s', () => {
    expect(OTA_MANIFEST_WINDOW_MINUTES_DEFAULT).toBe(15);
    expect(OTA_TOKEN_EXPIRY_MINUTES_DEFAULT).toBe(15);
    expect(OTA_HTTP_INACTIVITY_TIMEOUT_MS).toBe(60_000);
  });

  describe('token 14 / 15 / 16 min vs window 15 (invariante dura)', () => {
    it.each([
      { token: 14, expectTokenMin: 14, equalManifest: false },
      { token: 15, expectTokenMin: 15, equalManifest: true },
      { token: 16, expectTokenMin: 15, equalManifest: true }, // cap
    ])(
      'tokenExpiryMinutes=$token → efectivo $expectTokenMin min; ≤ manifest',
      ({ token, expectTokenMin, equalManifest }) => {
        const d = computeOtaDownloadDeadlines({
          now,
          manifestWindowMinutes: 15,
          tokenExpiryMinutes: token,
        });
        expect(d.tokenTtlMs).toBe(expectTokenMin * 60_000);
        expectTokenNotAfterManifest(d);
        if (equalManifest) {
          expect(d.tokenExpiresAt.getTime()).toBe(d.manifestExpiresAt.getTime());
        } else {
          expect(d.tokenExpiresAt.getTime()).toBeLessThan(
            d.manifestExpiresAt.getTime(),
          );
        }
        expect(d.manifestExpiresAt.toISOString()).toBe(
          '2026-07-19T18:15:00.000Z',
        );
      },
    );
  });

  it('token pedido 60 > window 15 → cap; nunca posterior al manifest', () => {
    const d = computeOtaDownloadDeadlines({
      now,
      manifestWindowMinutes: 15,
      tokenExpiryMinutes: 60,
    });
    expect(d.tokenTtlMs).toBe(15 * 60_000);
    expectTokenNotAfterManifest(d);
    expect(d.tokenExpiresAt.getTime()).toBe(d.manifestExpiresAt.getTime());
  });

  describe('valores inválidos', () => {
    it.each([
      {
        label: 'window 0',
        window: 0,
        token: 15,
        err: 'manifest_window_minutes_invalid',
      },
      {
        label: 'window negativo',
        window: -5,
        token: 15,
        err: 'manifest_window_minutes_invalid',
      },
      {
        label: 'token 0',
        window: 15,
        token: 0,
        err: 'token_expiry_minutes_invalid',
      },
      {
        label: 'token negativo',
        window: 15,
        token: -1,
        err: 'token_expiry_minutes_invalid',
      },
      {
        label: 'token NaN',
        window: 15,
        token: Number.NaN,
        err: 'token_expiry_minutes_invalid',
      },
      {
        label: 'window Infinity',
        window: Number.POSITIVE_INFINITY,
        token: 15,
        err: 'manifest_window_minutes_invalid',
      },
      {
        label: 'token no numérico (string)',
        window: 15,
        token: '15' as unknown as number,
        err: 'token_expiry_minutes_invalid',
      },
      {
        label: 'window no numérico',
        window: null as unknown as number,
        token: 15,
        err: 'manifest_window_minutes_invalid',
      },
    ])('$label', ({ window, token, err }) => {
      expect(() =>
        computeOtaDownloadDeadlines({
          now,
          manifestWindowMinutes: window,
          tokenExpiryMinutes: token,
        }),
      ).toThrow(err);
    });
  });

  it('un único now: issuedAt / token / manifest comparten el mismo instante base', () => {
    const shared = new Date('2026-07-19T20:00:00.000Z');
    const d = computeOtaDownloadDeadlines({
      now: shared,
      manifestWindowMinutes: 15,
      tokenExpiryMinutes: 14,
    });
    expect(d.issuedAt.getTime()).toBe(shared.getTime());
    expect(d.manifestExpiresAt.getTime() - d.issuedAt.getTime()).toBe(
      15 * 60_000,
    );
    expect(d.tokenExpiresAt.getTime() - d.issuedAt.getTime()).toBe(14 * 60_000);
    // Copia: mutar el Date de entrada no altera el resultado ya calculado.
    shared.setTime(0);
    expect(d.issuedAt.getTime()).toBe(
      new Date('2026-07-19T20:00:00.000Z').getTime(),
    );
  });

  it('defaults 15/15 alineados', () => {
    const d = computeOtaDownloadDeadlines({
      now,
      manifestWindowMinutes: OTA_MANIFEST_WINDOW_MINUTES_DEFAULT,
      tokenExpiryMinutes: OTA_TOKEN_EXPIRY_MINUTES_DEFAULT,
    });
    expect(d.tokenTtlMs).toBe(d.manifestWindowMs);
    expectTokenNotAfterManifest(d);
  });

  it('puro: no muta filas — solo calcula deadlines para nuevas inserciones', () => {
    // Documenta contrato: sin I/O; deployments existentes conservan tokenExpiresAt.
    const a = computeOtaDownloadDeadlines({
      now,
      manifestWindowMinutes: 15,
      tokenExpiryMinutes: 15,
    });
    const b = computeOtaDownloadDeadlines({
      now,
      manifestWindowMinutes: 15,
      tokenExpiryMinutes: 15,
    });
    expect(a).toEqual(b);
    expect(a.tokenExpiresAt).not.toBe(b.tokenExpiresAt); // nuevas instancias Date
  });
});
